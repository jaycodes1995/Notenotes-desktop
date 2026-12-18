const { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, globalShortcut, nativeImage, safeStorage } = require('electron');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null;
}

const GOOGLE_DESKTOP_CLIENT_ID =
  (process.env.VITE_GOOGLE_DESKTOP_CLIENT_ID || '').trim() ||
  '107223030727-4daa558k7m74psqe27426k3boeer8osd.apps.googleusercontent.com';
const GOOGLE_DESKTOP_CLIENT_SECRET =
  (process.env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET || '').trim();
const GOOGLE_WEB_CLIENT_ID =
  (process.env.VITE_GOOGLE_CLIENT_ID || '').trim() ||
  '107223030727-tf1ealerg1d4rjimj1t88tefvltjj83c.apps.googleusercontent.com';
const GOOGLE_OAUTH_CLIENT_ID =
  (process.env.VITE_GOOGLE_DESKTOP_CLIENT_ID || '').trim() ||
  (process.env.VITE_GOOGLE_CLIENT_ID &&
  process.env.VITE_GOOGLE_CLIENT_ID.trim() !== GOOGLE_WEB_CLIENT_ID
    ? process.env.VITE_GOOGLE_CLIENT_ID.trim()
    : '') ||
  GOOGLE_DESKTOP_CLIENT_ID;
const DEFAULT_DROPBOX_APP_KEY = process.env.VITE_DROPBOX_APP_KEY || '2rxfky8uqdoqubv';

function resolveGoogleClientSecret(clientId, explicitSecret) {
  const cleanId = typeof clientId === 'string' ? clientId.trim() : '';
  if (cleanId && cleanId === GOOGLE_WEB_CLIENT_ID && cleanId !== GOOGLE_DESKTOP_CLIENT_ID) {
    return '';
  }
  if (typeof explicitSecret === 'string' && explicitSecret.trim()) {
    return explicitSecret.trim();
  }
  return GOOGLE_DESKTOP_CLIENT_SECRET;
}
const DROPBOX_OAUTH_PORT = 42813;
const DROPBOX_OAUTH_CALLBACK_PATH = '/callback';
const inMemoryDropboxSessions = new Map();
const inMemoryGoogleSessions = new Map();

const DEFAULT_QUICK_NOTE_SHORTCUT = 'Alt+Q';

const DEFAULT_TRAY_SETTINGS = {
  minimizeToTray: true,
  quickNoteGlobalShortcut: true,
  quickNoteShortcut: DEFAULT_QUICK_NOTE_SHORTCUT,
};

let mainWindow = null;
let quickNoteWindow = null;
let tray = null;
let isQuitting = false;
let isMainWindowHiddenToTray = false;
let traySettings = { ...DEFAULT_TRAY_SETTINGS };
let registeredQuickNoteAccelerator = null;
let quickNoteOpacity = 1.0;
let appState = {
  activeProfileId: 'default',
  activeProfileUpdatedAt: 0,
  profiles: null,
};

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

function getPerfSettingsFilePath() {
  return path.join(app.getPath('userData'), 'notenotes-perf-settings.json');
}

function loadPerfSettingsSync() {
  try {
    const filePath = getPerfSettingsFilePath();
    if (!fsSync.existsSync(filePath)) return { disableHardwareAcceleration: false };
    const parsed = JSON.parse(fsSync.readFileSync(filePath, 'utf8'));
    return {
      disableHardwareAcceleration: Boolean(parsed && parsed.disableHardwareAcceleration),
    };
  } catch {
    return { disableHardwareAcceleration: false };
  }
}

function savePerfSettingsSync(next) {
  try {
    const filePath = getPerfSettingsFilePath();
    fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
    fsSync.writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // Ignore write errors
  }
}

let perfSettings = loadPerfSettingsSync();
if (perfSettings.disableHardwareAcceleration) {
  app.disableHardwareAcceleration();
}

function getTraySettingsFilePath() {
  return path.join(app.getPath('userData'), 'notenotes-tray-settings.json');
}

function getQuickNotePrefsFilePath() {
  return path.join(app.getPath('userData'), 'notenotes-quicknote-prefs.json');
}

function getAppStateFilePath() {
  return path.join(app.getPath('userData'), 'app-state.json');
}

function getOAuthSecretsFilePath() {
  return path.join(app.getPath('userData'), 'oauth-secrets.json');
}

function readOAuthSecretsStore() {
  try {
    const filePath = getOAuthSecretsFilePath();
    if (!fsSync.existsSync(filePath)) return { profiles: {} };
    const raw = fsSync.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.profiles && typeof parsed.profiles === 'object') {
      return parsed;
    }
  } catch {
    // Ignore read/parse errors and return clean store
  }
  return { profiles: {} };
}

function writeOAuthSecretsStore(store) {
  try {
    const filePath = getOAuthSecretsFilePath();
    fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fsSync.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
    fsSync.renameSync(tmpPath, filePath);
  } catch {
    try {
      fsSync.writeFileSync(getOAuthSecretsFilePath(), JSON.stringify(store, null, 2), 'utf8');
    } catch {
      // Ignore write failures
    }
  }
}

function saveSecureDropboxSession(profileId, sessionPatch) {
  const pid = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  const existing = readSecureDropboxSession(pid) || {};
  const nextRefreshToken =
    typeof sessionPatch.refreshToken === 'string' && sessionPatch.refreshToken.trim()
      ? sessionPatch.refreshToken.trim()
      : existing.refreshToken;
  const nextAccessToken =
    typeof sessionPatch.accessToken === 'string' && sessionPatch.accessToken.trim()
      ? sessionPatch.accessToken.trim()
      : existing.accessToken;
  const nextExpiresAt =
    typeof sessionPatch.expiresAt === 'number' && Number.isFinite(sessionPatch.expiresAt)
      ? sessionPatch.expiresAt
      : existing.expiresAt;
  const nextClientId =
    typeof sessionPatch.clientId === 'string' && sessionPatch.clientId.trim()
      ? sessionPatch.clientId.trim()
      : existing.clientId || DEFAULT_DROPBOX_APP_KEY;
  const nextAccountName =
    typeof sessionPatch.accountName === 'string' && sessionPatch.accountName.trim()
      ? sessionPatch.accountName.trim()
      : existing.accountName;
  const nextAccountEmail =
    typeof sessionPatch.accountEmail === 'string' && sessionPatch.accountEmail.trim()
      ? sessionPatch.accountEmail.trim()
      : existing.accountEmail;

  if (!nextRefreshToken && !nextAccessToken) {
    return false;
  }

  const secretPayload = {
    refreshToken: nextRefreshToken || '',
    accessToken: nextAccessToken || '',
    expiresAt: nextExpiresAt || null,
    clientId: nextClientId,
    accountName: nextAccountName || '',
    accountEmail: nextAccountEmail || '',
    updatedAt: Date.now(),
  };

  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(JSON.stringify(secretPayload)).toString('base64');
    const store = readOAuthSecretsStore();
    if (!store.profiles[pid] || typeof store.profiles[pid] !== 'object') {
      store.profiles[pid] = {};
    }
    store.profiles[pid].dropbox = {
      encryptedSession: encrypted,
      clientId: nextClientId,
      updatedAt: Date.now(),
    };
    writeOAuthSecretsStore(store);
    inMemoryDropboxSessions.delete(pid);
    return true;
  }

  // If OS keyring encryption is unavailable, keep only in memory for current session
  inMemoryDropboxSessions.set(pid, secretPayload);
  return false;
}

function readSecureDropboxSession(profileId) {
  const pid = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  const store = readOAuthSecretsStore();
  const entry = store.profiles && store.profiles[pid] ? store.profiles[pid].dropbox : null;
  if (entry && safeStorage.isEncryptionAvailable()) {
    if (typeof entry.encryptedSession === 'string') {
      try {
        const decryptedJson = safeStorage.decryptString(Buffer.from(entry.encryptedSession, 'base64'));
        const parsed = JSON.parse(decryptedJson);
        if (parsed && typeof parsed === 'object') {
          return {
            refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken.trim() : '',
            accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken.trim() : '',
            expiresAt:
              typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt)
                ? parsed.expiresAt
                : undefined,
            clientId:
              typeof parsed.clientId === 'string' && parsed.clientId.trim()
                ? parsed.clientId.trim()
                : DEFAULT_DROPBOX_APP_KEY,
            accountName: typeof parsed.accountName === 'string' ? parsed.accountName.trim() : undefined,
            accountEmail: typeof parsed.accountEmail === 'string' ? parsed.accountEmail.trim() : undefined,
          };
        }
      } catch {
        // Encrypted secret could not be decrypted on this machine/user
      }
    }
    if (typeof entry.encryptedRefreshToken === 'string') {
      try {
        const decrypted = safeStorage.decryptString(Buffer.from(entry.encryptedRefreshToken, 'base64'));
        if (decrypted && decrypted.trim()) {
          return {
            refreshToken: decrypted.trim(),
            accessToken: '',
            clientId:
              typeof entry.clientId === 'string' && entry.clientId.trim()
                ? entry.clientId.trim()
                : DEFAULT_DROPBOX_APP_KEY,
          };
        }
      } catch {
        // Ignore decrypt error
      }
    }
  }
  const mem = inMemoryDropboxSessions.get(pid);
  if (mem && (mem.refreshToken || mem.accessToken)) {
    return mem;
  }
  return null;
}

function clearSecureDropboxSession(profileId) {
  const pid = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  inMemoryDropboxSessions.delete(pid);
  const store = readOAuthSecretsStore();
  if (store.profiles && store.profiles[pid] && store.profiles[pid].dropbox) {
    delete store.profiles[pid].dropbox;
    writeOAuthSecretsStore(store);
  }
}

async function refreshDropboxAccessTokenOnMain(profileId, explicitClientId) {
  const pid = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  const stored = readSecureDropboxSession(pid);
  if (!stored || !stored.refreshToken) {
    throw new Error('No Dropbox refresh token is stored. Please sign in to Dropbox again.');
  }
  const resolvedClientId =
    (typeof explicitClientId === 'string' && explicitClientId.trim()) ||
    stored.clientId ||
    DEFAULT_DROPBOX_APP_KEY;

  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: stored.refreshToken,
      client_id: resolvedClientId,
    }).toString(),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    if (data && data.error === 'invalid_grant') {
      clearSecureDropboxSession(pid);
    }
    throw new Error(
      (data && (data.error_description || data.error)) ||
        `Dropbox token refresh failed (HTTP ${res.status}).`
    );
  }

  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : undefined;
  const expiresAt = expiresIn ? Date.now() + expiresIn * 1000 : undefined;

  saveSecureDropboxSession(pid, {
    accessToken: data.access_token,
    expiresAt,
    refreshToken:
      typeof data.refresh_token === 'string' && data.refresh_token.trim()
        ? data.refresh_token.trim()
        : stored.refreshToken,
    clientId: resolvedClientId,
  });

  return {
    accessToken: data.access_token,
    expiresIn,
    expiresAt,
    clientId: resolvedClientId,
  };
}

function parseJwtPayloadUnsafe(jwtToken) {
  if (typeof jwtToken !== 'string' || !jwtToken.includes('.')) return null;
  try {
    const parts = jwtToken.split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (base64.length % 4)) % 4;
    const json = Buffer.from(base64 + '='.repeat(padLen), 'base64').toString('utf8');
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function fetchGoogleUserInfoOnMain(accessToken) {
  if (typeof accessToken !== 'string' || !accessToken.trim()) return {};
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken.trim()}` },
    });
    if (!res.ok) return {};
    const data = await res.json().catch(() => ({}));
    return {
      userEmail: typeof data.email === 'string' && data.email.trim() ? data.email.trim() : undefined,
      accountName: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : undefined,
    };
  } catch {
    return {};
  }
}

function saveSecureGoogleSession(profileId, sessionPatch) {
  const pid = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  const existing = readSecureGoogleSession(pid) || {};
  const nextRefreshToken =
    typeof sessionPatch.refreshToken === 'string' && sessionPatch.refreshToken.trim()
      ? sessionPatch.refreshToken.trim()
      : existing.refreshToken;
  const nextAccessToken =
    typeof sessionPatch.accessToken === 'string' && sessionPatch.accessToken.trim()
      ? sessionPatch.accessToken.trim()
      : existing.accessToken;
  const nextExpiresAt =
    typeof sessionPatch.expiresAt === 'number' && Number.isFinite(sessionPatch.expiresAt)
      ? sessionPatch.expiresAt
      : existing.expiresAt;
  const nextClientId =
    typeof sessionPatch.clientId === 'string' && sessionPatch.clientId.trim()
      ? sessionPatch.clientId.trim()
      : existing.clientId || GOOGLE_OAUTH_CLIENT_ID;
  const nextClientSecret =
    typeof sessionPatch.clientSecret === 'string' && sessionPatch.clientSecret.trim()
      ? sessionPatch.clientSecret.trim()
      : existing.clientSecret || '';
  const nextScopeMode =
    sessionPatch.scopeMode === 'full' || sessionPatch.scopeMode === 'backup'
      ? sessionPatch.scopeMode
      : existing.scopeMode || 'backup';
  const nextUserEmail =
    typeof sessionPatch.userEmail === 'string' && sessionPatch.userEmail.trim()
      ? sessionPatch.userEmail.trim()
      : existing.userEmail;
  const nextAccountName =
    typeof sessionPatch.accountName === 'string' && sessionPatch.accountName.trim()
      ? sessionPatch.accountName.trim()
      : existing.accountName;

  if (!nextRefreshToken && !nextAccessToken) {
    return false;
  }

  const secretPayload = {
    refreshToken: nextRefreshToken || '',
    accessToken: nextAccessToken || '',
    expiresAt: nextExpiresAt || null,
    clientId: nextClientId,
    clientSecret: nextClientSecret,
    scopeMode: nextScopeMode,
    userEmail: nextUserEmail || '',
    accountName: nextAccountName || '',
    updatedAt: Date.now(),
  };

  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(JSON.stringify(secretPayload)).toString('base64');
    const store = readOAuthSecretsStore();
    if (!store.profiles[pid] || typeof store.profiles[pid] !== 'object') {
      store.profiles[pid] = {};
    }
    store.profiles[pid].google = {
      encryptedSession: encrypted,
      clientId: nextClientId,
      scopeMode: nextScopeMode,
      updatedAt: Date.now(),
    };
    writeOAuthSecretsStore(store);
    inMemoryGoogleSessions.delete(pid);
    return true;
  }

  inMemoryGoogleSessions.set(pid, secretPayload);
  return false;
}

function readSecureGoogleSession(profileId) {
  const pid = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  const store = readOAuthSecretsStore();
  const entry = store.profiles && store.profiles[pid] ? store.profiles[pid].google : null;
  if (entry && safeStorage.isEncryptionAvailable() && typeof entry.encryptedSession === 'string') {
    try {
      const decryptedJson = safeStorage.decryptString(Buffer.from(entry.encryptedSession, 'base64'));
      const parsed = JSON.parse(decryptedJson);
      if (parsed && typeof parsed === 'object') {
        const storedRefreshToken =
          typeof parsed.refreshToken === 'string' ? parsed.refreshToken.trim() : '';
        const storedClientId =
          typeof parsed.clientId === 'string' && parsed.clientId.trim()
            ? parsed.clientId.trim()
            : '';
        const normalizedClientId =
          storedClientId && (storedClientId !== GOOGLE_WEB_CLIENT_ID || Boolean(storedRefreshToken))
            ? storedClientId
            : GOOGLE_OAUTH_CLIENT_ID;
        return {
          refreshToken: storedRefreshToken,
          accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken.trim() : '',
          expiresAt:
            typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt)
              ? parsed.expiresAt
              : undefined,
          clientId: normalizedClientId,
          clientSecret:
            typeof parsed.clientSecret === 'string' ? parsed.clientSecret.trim() : '',
          scopeMode: parsed.scopeMode === 'full' ? 'full' : 'backup',
          userEmail: typeof parsed.userEmail === 'string' ? parsed.userEmail.trim() : undefined,
          accountName: typeof parsed.accountName === 'string' ? parsed.accountName.trim() : undefined,
        };
      }
    } catch {
      // Encrypted secret could not be decrypted on this machine/user
    }
  }
  const mem = inMemoryGoogleSessions.get(pid);
  if (mem && (mem.refreshToken || mem.accessToken)) {
    return mem;
  }
  return null;
}

function clearSecureGoogleSession(profileId) {
  const pid = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  inMemoryGoogleSessions.delete(pid);
  const store = readOAuthSecretsStore();
  if (store.profiles && store.profiles[pid] && store.profiles[pid].google) {
    delete store.profiles[pid].google;
    writeOAuthSecretsStore(store);
  }
}

async function refreshGoogleAccessTokenOnMain(profileId, explicitClientId, explicitClientSecret) {
  const pid = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  const stored = readSecureGoogleSession(pid);
  if (!stored || !stored.refreshToken) {
    throw new Error('No Google refresh token is stored. Please sign in with Google again.');
  }
  const candidateClientId =
    (typeof explicitClientId === 'string' && explicitClientId.trim()) ||
    stored.clientId ||
    GOOGLE_OAUTH_CLIENT_ID;
  const resolvedClientId =
    candidateClientId === GOOGLE_WEB_CLIENT_ID ? GOOGLE_OAUTH_CLIENT_ID : candidateClientId;
  const resolvedClientSecret = resolveGoogleClientSecret(
    resolvedClientId,
    explicitClientSecret || stored.clientSecret
  );

  const tokenParams = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: stored.refreshToken,
    client_id: resolvedClientId,
  });
  if (resolvedClientSecret) {
    tokenParams.set('client_secret', resolvedClientSecret);
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenParams.toString(),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    if (data && data.error === 'invalid_grant') {
      clearSecureGoogleSession(pid);
      const revokedErr = new Error(
        data.error_description || 'invalid_grant: Google refresh token was revoked or expired. Please sign in with Google again.'
      );
      revokedErr.code = 'invalid_grant';
      throw revokedErr;
    }
    throw new Error(
      (data && (data.error_description || data.error)) ||
        `Google token refresh failed (HTTP ${res.status}).`
    );
  }

  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
  const expiresAt = Date.now() + expiresIn * 1000;

  let userEmail = stored.userEmail;
  let accountName = stored.accountName;
  if (!userEmail) {
    const info = await fetchGoogleUserInfoOnMain(data.access_token);
    userEmail = info.userEmail || userEmail;
    accountName = info.accountName || accountName;
  }

  saveSecureGoogleSession(pid, {
    accessToken: data.access_token,
    expiresAt,
    refreshToken:
      typeof data.refresh_token === 'string' && data.refresh_token.trim()
        ? data.refresh_token.trim()
        : stored.refreshToken,
    clientId: resolvedClientId,
    clientSecret: resolvedClientSecret,
    scopeMode: stored.scopeMode || 'backup',
    userEmail,
    accountName,
  });

  return {
    accessToken: data.access_token,
    expiresIn,
    expiresAt,
    clientId: resolvedClientId,
    scopeMode: stored.scopeMode || 'backup',
    userEmail: userEmail || '',
    accountName: accountName || '',
  };
}

function loadAppStateFromDisk() {
  try {
    const filePath = getAppStateFilePath();
    if (!fsSync.existsSync(filePath)) return;
    const raw = fsSync.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const nextActiveId =
        typeof parsed.activeProfileId === 'string' && parsed.activeProfileId.trim()
          ? parsed.activeProfileId.trim()
          : 'default';
      const nextUpdatedAt =
        typeof parsed.activeProfileUpdatedAt === 'number' && Number.isFinite(parsed.activeProfileUpdatedAt)
          ? parsed.activeProfileUpdatedAt
          : 0;
      const nextProfiles = Array.isArray(parsed.profiles) && parsed.profiles.length > 0
        ? parsed.profiles
        : null;
      appState = {
        activeProfileId: nextActiveId,
        activeProfileUpdatedAt: nextUpdatedAt,
        profiles: nextProfiles,
      };
    }
  } catch {
    // Keep existing in-memory appState if disk read fails
  }
}

function saveAppStateToDisk() {
  try {
    const filePath = getAppStateFilePath();
    const dir = path.dirname(filePath);
    fsSync.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fsSync.writeFileSync(tmpPath, JSON.stringify(appState, null, 2), 'utf8');
    fsSync.renameSync(tmpPath, filePath);
  } catch {
    try {
      fsSync.writeFileSync(getAppStateFilePath(), JSON.stringify(appState, null, 2), 'utf8');
    } catch {
      // Ignore write errors
    }
  }
}

function applyAppStateUpdate(payload, senderWebContentsId) {
  if (!payload) return appState;
  const incomingId =
    typeof payload === 'string'
      ? payload.trim()
      : typeof payload.activeProfileId === 'string'
      ? payload.activeProfileId.trim()
      : '';
  const incomingUpdatedAt =
    typeof payload === 'object' &&
    typeof payload.activeProfileUpdatedAt === 'number' &&
    Number.isFinite(payload.activeProfileUpdatedAt)
      ? payload.activeProfileUpdatedAt
      : Date.now();
  const incomingProfiles =
    typeof payload === 'object' && Array.isArray(payload.profiles) && payload.profiles.length > 0
      ? payload.profiles
      : appState.profiles;

  const previousId = appState.activeProfileId;
  appState = {
    activeProfileId: incomingId || appState.activeProfileId || 'default',
    activeProfileUpdatedAt: incomingUpdatedAt,
    profiles: incomingProfiles,
  };
  saveAppStateToDisk();

  if (appState.activeProfileId && appState.activeProfileId !== previousId) {
    const targets = [mainWindow, quickNoteWindow];
    for (const win of targets) {
      if (win && !win.isDestroyed() && win.webContents.id !== senderWebContentsId) {
        try {
          win.webContents.send('profile:active-changed', appState.activeProfileId);
        } catch {
          // Ignore send failures during window teardown
        }
      }
    }
  }

  return appState;
}

function loadTraySettingsFromDisk() {
  try {
    const filePath = getTraySettingsFilePath();
    if (!fsSync.existsSync(filePath)) return;
    const raw = fsSync.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      traySettings = {
        minimizeToTray: parsed.minimizeToTray !== false,
        quickNoteGlobalShortcut: parsed.quickNoteGlobalShortcut !== false,
        quickNoteShortcut:
          typeof parsed.quickNoteShortcut === 'string'
            ? parsed.quickNoteShortcut.trim()
            : DEFAULT_QUICK_NOTE_SHORTCUT,
      };
    }
  } catch {
    traySettings = { ...DEFAULT_TRAY_SETTINGS };
  }
}

function saveTraySettingsToDisk() {
  try {
    const filePath = getTraySettingsFilePath();
    fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
    fsSync.writeFileSync(filePath, JSON.stringify(traySettings, null, 2), 'utf8');
  } catch {
    // Ignore settings write failure
  }
}

function clampQuickNoteOpacity(value) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 1.0;
  const clamped = Math.min(1.0, Math.max(0.6, num));
  return Math.round(clamped * 100) / 100;
}

function loadQuickNotePrefsFromDisk() {
  try {
    const filePath = getQuickNotePrefsFilePath();
    if (!fsSync.existsSync(filePath)) return;
    const raw = fsSync.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.opacity !== undefined) {
      quickNoteOpacity = clampQuickNoteOpacity(parsed.opacity);
    }
  } catch {
    quickNoteOpacity = 1.0;
  }
}

function saveQuickNotePrefsToDisk() {
  try {
    const filePath = getQuickNotePrefsFilePath();
    fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
    fsSync.writeFileSync(
      filePath,
      JSON.stringify({ opacity: clampQuickNoteOpacity(quickNoteOpacity) }, null, 2),
      'utf8'
    );
  } catch {
    // Ignore quick-note prefs write failure
  }
}

function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function attachSpellcheckContextMenu(win) {
  win.webContents.on('context-menu', (_event, params) => {
    const { MenuItem } = require('electron');
    const { editFlags, dictionarySuggestions, misspelledWord } = params;
    const menu = new Menu();

    if (misspelledWord && dictionarySuggestions && dictionarySuggestions.length > 0) {
      for (const suggestion of dictionarySuggestions) {
        menu.append(new MenuItem({
          label: suggestion,
          click: () => win.webContents.replaceMisspelling(suggestion)
        }));
      }
      menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({
        label: `Add "${misspelledWord}" to Dictionary`,
        click: () => win.webContents.session.addWordToSpellCheckerDictionary(misspelledWord)
      }));
      menu.append(new MenuItem({ type: 'separator' }));
    }

    if (editFlags.canCut) menu.append(new MenuItem({ role: 'cut' }));
    if (editFlags.canCopy) menu.append(new MenuItem({ role: 'copy' }));
    if (editFlags.canPaste) menu.append(new MenuItem({ role: 'paste' }));
    if (editFlags.canSelectAll) menu.append(new MenuItem({ role: 'selectAll' }));

    if (menu.items.length > 0) {
      menu.popup();
    }
  });
}

function showAndFocusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
}

function toggleMainWindowVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused() && traySettings.minimizeToTray) {
    mainWindow.hide();
    return;
  }
  showAndFocusMainWindow();
}

function resolveAppIconPath() {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'build', 'icon.png')
    : path.join(__dirname, '..', 'build', 'icon.png');
  if (iconPath && fsSync.existsSync(iconPath)) {
    return iconPath;
  }

  const resPath = process.resourcesPath || '';
  const fallbacks = [
    path.join(resPath, 'build', 'icon.ico'),
    path.join(resPath, 'icon.png'),
    path.join(resPath, 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(__dirname, '../dist/icon.png'),
    path.join(__dirname, '../dist/icon.ico'),
    path.join(__dirname, '../public/icon.png'),
    path.join(__dirname, '../public/icon.ico'),
  ];

  for (const p of fallbacks) {
    try {
      if (p && fsSync.existsSync(p)) {
        return p;
      }
    } catch {
      // Ignore path check failures
    }
  }
  return '';
}

function loadFallbackIconImage() {
  // Fallback 32x32 cyan N badge DataURL if build/icon.png is missing in dev
  const fallbackPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAABMSURBVHgB7dJBDQAwDAPBUf8uHwRzXwR76H15M8w0mU8w2Yn7M5qNsO3ODNvN3L3bLdvt2w/b7cfN9vuJ+zf839l/AHs6T5tT+eX5AAAAAElFTkSuQmCC';
  try {
    const fallback = nativeImage.createFromDataURL(fallbackPng);
    if (fallback && !fallback.isEmpty()) {
      return fallback;
    }
  } catch {
    // Ignore
  }
  return nativeImage.createEmpty();
}

function getWindowIconOption() {
  const iconPath = resolveAppIconPath();
  if (iconPath) return iconPath;
  return loadFallbackIconImage();
}

function loadAppIconImage() {
  const iconPath = resolveAppIconPath();
  if (iconPath) {
    try {
      const img = nativeImage.createFromPath(iconPath);
      if (img && !img.isEmpty()) {
        const size = img.getSize();
        if (size.width > 32 || size.height > 32) {
          return img.resize({ width: 32, height: 32, quality: 'best' });
        }
        return img;
      }
    } catch {
      // Ignore and fall back
    }
  }
  return loadFallbackIconImage().resize({ width: 16, height: 16 });
}

function wasLaunchedHiddenAtLogin() {
  if (process.argv.includes('--hidden')) {
    return true;
  }
  try {
    const loginSettings =
      process.platform === 'win32'
        ? app.getLoginItemSettings({ path: process.execPath, args: ['--hidden'] })
        : app.getLoginItemSettings();
    return Boolean(loginSettings && loginSettings.wasOpenedAtLogin);
  } catch {
    return false;
  }
}

function updateMainWindowHiddenToTray(nextHidden) {
  const normalized = Boolean(nextHidden);
  if (isMainWindowHiddenToTray === normalized) return;
  isMainWindowHiddenToTray = normalized;
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send('window:hidden-to-tray-changed', isMainWindowHiddenToTray);
    } catch {
      // Ignore send errors if webContents is not ready
    }
  }
}

function createMainWindow(options = {}) {
  const startHidden = Boolean(options.startHidden && traySettings.minimizeToTray);
  isMainWindowHiddenToTray = startHidden;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    show: !startHidden,
    title: 'NoteNotes',
    icon: getWindowIconOption(),
    backgroundColor: '#09090b',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  attachSpellcheckContextMenu(mainWindow);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const activeProfileQuery = appState.activeProfileId || 'default';
  const devUrl = process.env.ELECTRON_START_URL || (!app.isPackaged ? 'http://localhost:3000' : '');
  if (!app.isPackaged && devUrl) {
    let targetDevUrl = devUrl;
    try {
      const parsed = new URL(devUrl);
      parsed.searchParams.set('profile', activeProfileQuery);
      targetDevUrl = parsed.toString();
    } catch {
      targetDevUrl = `${devUrl}${devUrl.includes('?') ? '&' : '?'}profile=${encodeURIComponent(activeProfileQuery)}`;
    }
    mainWindow.loadURL(targetDevUrl).catch(() => {
      mainWindow.loadFile(path.join(__dirname, '../dist/index.html'), {
        query: { profile: activeProfileQuery },
      });
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'), {
      query: { profile: activeProfileQuery },
    });
  }

  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('window:hidden-to-tray-changed', isMainWindowHiddenToTray);
      } catch {
        // Ignore send errors
      }
      scheduleStartupUpdateCheck();
    }
  });

  mainWindow.on('hide', () => {
    if (!isQuitting) {
      updateMainWindowHiddenToTray(true);
    }
  });

  mainWindow.on('show', () => {
    updateMainWindowHiddenToTray(false);
  });

  mainWindow.on('restore', () => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      updateMainWindowHiddenToTray(false);
    }
  });

  mainWindow.on('close', (event) => {
    saveAppStateToDisk();
    if (!isQuitting && traySettings.minimizeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    isMainWindowHiddenToTray = false;
  });
}

function safeSetQuickNoteOpacity(opacity) {
  if (!quickNoteWindow || quickNoteWindow.isDestroyed()) return;
  if (typeof quickNoteWindow.setOpacity !== 'function') return;
  try {
    quickNoteWindow.setOpacity(opacity);
  } catch {
    // Ignore Linux Wayland/X11 compositors or platforms without native window opacity support
  }
}

function openOrFocusQuickNoteWindow() {
  const savedOpacity = clampQuickNoteOpacity(quickNoteOpacity);
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    if (!quickNoteWindow.isVisible()) quickNoteWindow.show();
    if (quickNoteWindow.isMinimized()) quickNoteWindow.restore();
    quickNoteWindow.focus();
    safeSetQuickNoteOpacity(savedOpacity);
    try {
      quickNoteWindow.webContents.send('quick-note:focus');
    } catch {
      // Ignore if not ready
    }
    return;
  }

  quickNoteWindow = new BrowserWindow({
    width: 420,
    height: 340,
    minWidth: 340,
    minHeight: 280,
    alwaysOnTop: true,
    resizable: true,
    autoHideMenuBar: true,
    opacity: savedOpacity,
    title: 'NoteNotes — Quick Note',
    icon: getWindowIconOption(),
    backgroundColor: '#09090b',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  quickNoteWindow.once('ready-to-show', () => {
    if (!quickNoteWindow || quickNoteWindow.isDestroyed()) return;
    safeSetQuickNoteOpacity(clampQuickNoteOpacity(quickNoteOpacity));
  });

  attachSpellcheckContextMenu(quickNoteWindow);

  quickNoteWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const activeProfileQuery = appState.activeProfileId || 'default';
  const devUrl = process.env.ELECTRON_START_URL || (!app.isPackaged ? 'http://localhost:3000' : '');
  if (!app.isPackaged && devUrl) {
    let quickDevUrl = devUrl;
    try {
      const parsed = new URL(devUrl);
      parsed.searchParams.set('mode', 'quick-note');
      parsed.searchParams.set('profile', activeProfileQuery);
      quickDevUrl = parsed.toString();
    } catch {
      quickDevUrl = `${devUrl}${devUrl.includes('?') ? '&' : '?'}mode=quick-note&profile=${encodeURIComponent(activeProfileQuery)}`;
    }
    quickNoteWindow.loadURL(quickDevUrl).catch(() => {
      quickNoteWindow.loadFile(path.join(__dirname, '../dist/index.html'), {
        query: { mode: 'quick-note', profile: activeProfileQuery },
      });
    });
  } else {
    quickNoteWindow.loadFile(path.join(__dirname, '../dist/index.html'), {
      query: { mode: 'quick-note', profile: activeProfileQuery },
    });
  }

  quickNoteWindow.on('closed', () => {
    quickNoteWindow = null;
  });
}

function buildTrayContextMenu() {
  const activeShortcut =
    typeof traySettings.quickNoteShortcut === 'string' && traySettings.quickNoteShortcut.trim()
      ? traySettings.quickNoteShortcut.trim()
      : DEFAULT_QUICK_NOTE_SHORTCUT;
  const quickNoteLabel =
    traySettings.quickNoteGlobalShortcut && activeShortcut
      ? `Quick Note (${activeShortcut})`
      : 'Quick Note Mini Window';

  return Menu.buildFromTemplate([
    {
      label: 'Open NoteNotes',
      click: () => showAndFocusMainWindow(),
    },
    {
      label: quickNoteLabel,
      click: () => openOrFocusQuickNoteWindow(),
    },
    {
      label: 'Sync Now',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('tray:sync-now');
        } else {
          showAndFocusMainWindow();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit NoteNotes',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
}

function updateSystemTrayMenu() {
  if (!tray) return;
  try {
    tray.setContextMenu(buildTrayContextMenu());
  } catch {
    // Ignore tray menu update failures
  }
}

function createSystemTray() {
  if (tray) return;
  let candidateTray = null;
  try {
    const icon = loadAppIconImage();
    candidateTray = new Tray(icon);
    candidateTray.setToolTip('NoteNotes — Click to open');
    candidateTray.setContextMenu(buildTrayContextMenu());
    candidateTray.on('click', () => {
      toggleMainWindowVisibility();
    });
    tray = candidateTray;
  } catch {
    if (candidateTray && typeof candidateTray.destroy === 'function') {
      try {
        candidateTray.destroy();
      } catch {
        // Ignore cleanup failure
      }
    }
    tray = null;
  }
}

function syncQuickNoteGlobalShortcut() {
  if (registeredQuickNoteAccelerator) {
    try {
      globalShortcut.unregister(registeredQuickNoteAccelerator);
    } catch {
      // Ignore unregister errors
    }
    registeredQuickNoteAccelerator = null;
  }

  const accelerator =
    typeof traySettings.quickNoteShortcut === 'string'
      ? traySettings.quickNoteShortcut.trim()
      : '';

  if (!traySettings.quickNoteGlobalShortcut || !accelerator) {
    return { ok: true, accelerator: '' };
  }

  try {
    const registered = globalShortcut.register(accelerator, () => {
      openOrFocusQuickNoteWindow();
    });
    if (!registered) {
      return {
        ok: false,
        error: `Shortcut "${accelerator}" is already in use by another Windows app or could not be registered.`,
      };
    }
    registeredQuickNoteAccelerator = accelerator;
    return { ok: true, accelerator };
  } catch (err) {
    return {
      ok: false,
      error:
        err && err.message
          ? `Failed to register shortcut "${accelerator}": ${err.message}`
          : `Failed to register shortcut "${accelerator}".`,
    };
  }
}

function buildFirebaseQuickAuthPageHtml(port, firebaseConfig, scopes) {
  const safeConfigJson = JSON.stringify(firebaseConfig || {}).replace(/</g, '\\u003c');
  const safeScopesJson = JSON.stringify(Array.isArray(scopes) ? scopes : []).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>NoteNotes — Quick Sign-In with Google</title>
  <style>
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #09090b;
      color: #f4f4f5;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }
    .card {
      background: #18181b;
      border: 1px solid #27272a;
      border-radius: 14px;
      padding: 28px 32px;
      max-width: 440px;
      width: 90%;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
    }
    h2 { margin: 0 0 10px; font-size: 20px; color: #22d3ee; }
    p { margin: 0 0 18px; font-size: 14px; line-height: 1.5; color: #a1a1aa; }
    button {
      background: #0891b2;
      color: #ffffff;
      border: 0;
      border-radius: 10px;
      padding: 11px 20px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { background: #06b6d4; }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
  </style>
  <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js"></script>
  <script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js"></script>
</head>
<body>
  <div class="card">
    <h2 id="title">Quick Sign-In with Google</h2>
    <p id="message">Click below to open the Google account selector for your 1-hour NoteNotes Drive session.</p>
    <button id="continueBtn" type="button">Continue with Google</button>
  </div>
  <script>
    (function () {
      var titleEl = document.getElementById('title');
      var msgEl = document.getElementById('message');
      var btnEl = document.getElementById('continueBtn');
      var fbConfig = ${safeConfigJson};
      var requestedScopes = ${safeScopesJson};

      function postBack(payload) {
        return fetch('/callback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      try {
        if (!window.firebase || !fbConfig || !fbConfig.apiKey || !fbConfig.authDomain) {
          throw new Error('Firebase configuration missing for Quick Google Sign-In.');
        }
        if (!firebase.apps.length) {
          firebase.initializeApp(fbConfig);
        }
        var provider = new firebase.auth.GoogleAuthProvider();
        requestedScopes.forEach(function (scope) {
          if (scope) provider.addScope(scope);
        });
        provider.setCustomParameters({ prompt: 'select_account' });

        var runPopup = function () {
          btnEl.disabled = true;
          titleEl.textContent = 'Signing in with Google...';
          titleEl.style.color = '#22d3ee';
          msgEl.textContent = 'Complete sign-in in the Google popup window.';
          firebase.auth().signInWithPopup(provider)
            .then(function (result) {
              var cred = result && result.credential ? result.credential : {};
              var payload = {
                idToken: cred.idToken || '',
                accessToken: cred.accessToken || '',
                email: (result && result.user && result.user.email) || ''
              };
              if (!payload.accessToken && !payload.idToken) {
                throw new Error('Google did not return an access token.');
              }
              return postBack(payload).then(function (res) {
                if (!res.ok) throw new Error('Callback rejected with HTTP ' + res.status);
                titleEl.textContent = 'Signed in to NoteNotes';
                titleEl.style.color = '#34d399';
                msgEl.textContent = 'Connected! You can close this browser tab and return to NoteNotes.';
                btnEl.style.display = 'none';
              });
            })
            .catch(function (err) {
              btnEl.disabled = false;
              var code = err && err.code ? String(err.code) : '';
              if (code === 'auth/popup-blocked') {
                titleEl.textContent = 'Click Continue to Sign In';
                titleEl.style.color = '#fbbf24';
                msgEl.textContent = 'Your browser blocked the automatic popup. Click Continue with Google below.';
                return;
              }
              titleEl.textContent = 'Google Sign-In Failed';
              titleEl.style.color = '#f87171';
              msgEl.textContent = (err && err.message) ? err.message : 'Google sign-in failed.';
              postBack({ error: code || 'sign_in_failed', errorDescription: msgEl.textContent }).catch(function () {});
            });
        };

        btnEl.addEventListener('click', runPopup);
        setTimeout(runPopup, 150);
      } catch (err) {
        btnEl.disabled = false;
        titleEl.textContent = 'Sign-In Setup Error';
        titleEl.style.color = '#f87171';
        msgEl.textContent = err && err.message ? err.message : 'Unexpected browser sign-in error.';
      }
    })();
  </script>
</body>
</html>`;
}

function runGoogleOAuthFlow(rawInput) {
  const isLegacyArray = Array.isArray(rawInput);
  const rawScopes = isLegacyArray ? rawInput : rawInput && rawInput.scopes;
  const firebaseConfig = !isLegacyArray && rawInput && rawInput.firebaseConfig ? rawInput.firebaseConfig : null;
  const scopes = Array.isArray(rawScopes)
    ? rawScopes.filter((s) => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
    : [];

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId = null;

    const server = http.createServer((req, res) => {
      const requestUrl = req.url || '/';

      if (req.method === 'GET' && (requestUrl === '/' || requestUrl.startsWith('/?'))) {
        const address = server.address();
        const activePort = typeof address === 'object' && address ? address.port : 0;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(buildFirebaseQuickAuthPageHtml(activePort, firebaseConfig, scopes));
        return;
      }

      if (req.method === 'POST' && requestUrl.startsWith('/callback')) {
        let body = '';
        let tooLarge = false;

        req.on('data', (chunk) => {
          body += chunk;
          if (body.length > 65536) {
            tooLarge = true;
            req.destroy();
          }
        });

        req.on('end', () => {
          if (tooLarge) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
            finishWithError(new Error('Google OAuth callback payload exceeded limit.'));
            return;
          }

          let parsed = {};
          try {
            parsed = JSON.parse(body || '{}');
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Invalid JSON payload' }));
            finishWithError(new Error('Invalid JSON received from Google OAuth callback.'));
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));

          if (parsed.error || (!parsed.idToken && !parsed.accessToken)) {
            const msg =
              parsed.errorDescription ||
              parsed.error ||
              'Missing authentication token from Google sign-in.';
            finishWithError(new Error(msg));
            return;
          }

          finishWithSuccess({
            idToken: parsed.idToken || '',
            accessToken: parsed.accessToken || null,
            email: typeof parsed.email === 'string' ? parsed.email : null,
          });
        });
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      try {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        server.close();
      } catch {
        // Ignore server close errors
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    };

    const finishWithSuccess = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const finishWithError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    server.on('error', (err) => {
      finishWithError(err);
    });

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address !== 'object') {
        finishWithError(new Error('Failed to bind temporary localhost OAuth callback server.'));
        return;
      }

      const port = address.port;
      const localAuthUrl = `http://localhost:${port}`;

      timeoutId = setTimeout(() => {
        finishWithError(new Error('Google sign-in timed out after 3 minutes. Please try again.'));
      }, 3 * 60 * 1000);

      shell.openExternal(localAuthUrl).catch((err) => {
        finishWithError(err);
      });
    });
  });
}

function escapeHtmlText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildStaticOAuthResultHtml(ok, title, message) {
  const safeTitle = escapeHtmlText(title);
  const safeMessage = escapeHtmlText(message);
  const headingColor = ok ? '#22d3ee' : '#f87171';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${safeTitle}</title>
  <style>
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #09090b;
      color: #f4f4f5;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }
    .card {
      background: #18181b;
      border: 1px solid #27272a;
      border-radius: 14px;
      padding: 28px 32px;
      max-width: 440px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
    }
    h2 { margin: 0 0 10px; font-size: 20px; color: ${headingColor}; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: #a1a1aa; }
  </style>
</head>
<body>
  <div class="card">
    <h2>${safeTitle}</h2>
    <p>${safeMessage}</p>
  </div>
</body>
</html>`;
}

function buildGenericOAuthCallbackHtml(port, providerName) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>NoteNotes ${providerName} Sign-In</title>
  <style>
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #09090b;
      color: #f4f4f5;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }
    .card {
      background: #18181b;
      border: 1px solid #27272a;
      border-radius: 14px;
      padding: 28px 32px;
      max-width: 440px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
    }
    h2 { margin: 0 0 10px; font-size: 20px; color: #22d3ee; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: #a1a1aa; }
  </style>
</head>
<body>
  <div class="card">
    <h2 id="title">Completing ${providerName} Authorization...</h2>
    <p id="message">Capturing OAuth credentials and returning them to NoteNotes.</p>
  </div>
  <script>
    (function () {
      var titleEl = document.getElementById('title');
      var msgEl = document.getElementById('message');
      try {
        var hashParams = new URLSearchParams(window.location.hash ? window.location.hash.slice(1) : '');
        var queryParams = new URLSearchParams(window.location.search || '');
        var payload = {
          accessToken: hashParams.get('access_token') || queryParams.get('access_token') || '',
          code: queryParams.get('code') || hashParams.get('code') || '',
          state: hashParams.get('state') || queryParams.get('state') || '',
          expiresIn: Number(hashParams.get('expires_in') || queryParams.get('expires_in')) || 0,
          error: hashParams.get('error') || queryParams.get('error') || '',
          errorDescription: hashParams.get('error_description') || queryParams.get('error_description') || ''
        };
        fetch('http://localhost:${port}/oauth-callback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        })
          .then(function (res) { return res.json(); })
          .then(function (data) {
            if (!data || !data.ok) {
              titleEl.textContent = '${providerName} Authorization Failed';
              titleEl.style.color = '#f87171';
              msgEl.textContent = (data && data.error) || payload.errorDescription || payload.error || 'Token capture failed.';
            } else {
              titleEl.textContent = 'Signed in to NoteNotes';
              msgEl.textContent = 'Signed in to NoteNotes — you can close this tab.';
            }
          })
          .catch(function (err) {
            titleEl.textContent = 'Authorization Callback Error';
            titleEl.style.color = '#f87171';
            msgEl.textContent = err && err.message ? err.message : 'Could not communicate with NoteNotes.';
          });
      } catch (err) {
        titleEl.textContent = 'Authorization Error';
        titleEl.style.color = '#f87171';
        msgEl.textContent = err && err.message ? err.message : 'Unexpected browser callback error.';
      }
    })();
  </script>
</body>
</html>`;
}

function listenOnPreferredPort(server, preferredPorts, providerLabel) {
  const ports = Array.isArray(preferredPorts) && preferredPorts.length > 0 ? [...preferredPorts] : [0];
  return new Promise((resolve, reject) => {
    const tryNext = () => {
      const nextPort = ports.length > 0 ? ports.shift() : 0;
      const onError = (err) => {
        if (ports.length > 0 && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
          tryNext();
          return;
        }
        if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES') && nextPort === DROPBOX_OAUTH_PORT) {
          reject(
            new Error(
              `Local port ${DROPBOX_OAUTH_PORT} is already in use. Close any conflicting process so ${providerLabel || 'Dropbox'} OAuth (http://localhost:${DROPBOX_OAUTH_PORT}${DROPBOX_OAUTH_CALLBACK_PATH}) can complete.`
            )
          );
          return;
        }
        reject(err);
      };
      server.once('error', onError);
      server.listen(nextPort, '127.0.0.1', () => {
        server.removeListener('error', onError);
        resolve();
      });
    };
    tryNext();
  });
}

function runGenericOAuthCapture(options) {
  const {
    provider = 'gdrive',
    clientId,
    clientSecret,
    redirectUri,
    scopes,
    state,
    profileId = 'default',
    driveScopeMode = 'full',
    codeChallenge,
    codeVerifier,
    preferredPorts,
  } = options || {};

  const trimmedClientId = typeof clientId === 'string' ? clientId.trim() : '';
  const resolvedClientId =
    provider === 'dropbox'
      ? trimmedClientId || DEFAULT_DROPBOX_APP_KEY
      : provider === 'gdrive'
      ? trimmedClientId && trimmedClientId !== GOOGLE_WEB_CLIENT_ID
        ? trimmedClientId
        : GOOGLE_OAUTH_CLIENT_ID
      : trimmedClientId;
  const resolvedGoogleSecret =
    provider === 'gdrive' ? resolveGoogleClientSecret(resolvedClientId, clientSecret) : '';
  let parsedRedirectPort = null;
  if (typeof redirectUri === 'string' && redirectUri.trim()) {
    try {
      const parsedRedirect = new URL(redirectUri.trim());
      const p = Number(parsedRedirect.port);
      if (Number.isInteger(p) && p > 0) {
        parsedRedirectPort = p;
      }
    } catch {
      // Ignore invalid redirectUri string
    }
  }
  const resolvedPreferredPorts =
    Array.isArray(preferredPorts) && preferredPorts.length > 0
      ? preferredPorts
      : parsedRedirectPort
      ? [parsedRedirectPort]
      : provider === 'dropbox' || provider === 'gdrive'
      ? [DROPBOX_OAUTH_PORT]
      : [0];

  const providerLabel =
    provider === 'onedrive' ? 'OneDrive' : provider === 'dropbox' ? 'Dropbox' : 'Google Drive';

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId = null;
    let activeRedirectUri = '';
    let activeTokenUrl = '';

    const completeCodeExchange = async (code) => {
      const exchangeParams = new URLSearchParams({
        client_id: resolvedClientId,
        grant_type: 'authorization_code',
        code,
        redirect_uri: activeRedirectUri,
        code_verifier: codeVerifier,
      });
      if (provider === 'gdrive' && resolvedGoogleSecret) {
        exchangeParams.set('client_secret', resolvedGoogleSecret);
      }
      const tokenRes = await fetch(activeTokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: exchangeParams.toString(),
      });
      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData.access_token) {
        const rawErr =
          tokenData.error_description ||
          tokenData.error ||
          `Token exchange failed (HTTP ${tokenRes.status}).`;
        if (provider === 'gdrive' && /client_secret is missing/i.test(rawErr)) {
          throw new Error(
            'client_secret is missing. Open Options -> Sync & Backup -> "Advanced: Custom Client ID / Secret Override" to paste your Google Desktop Client Secret and sign in again.'
          );
        }
        throw new Error(rawErr);
      }
      return {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || undefined,
        expiresIn: typeof tokenData.expires_in === 'number' ? tokenData.expires_in : undefined,
        idToken: typeof tokenData.id_token === 'string' ? tokenData.id_token : undefined,
      };
    };

    const persistAndResolveProviderTokens = async ({ accessToken, refreshToken, expiresIn, idToken }) => {
      const expiresAt = expiresIn ? Date.now() + expiresIn * 1000 : undefined;
      let hasRefreshToken = Boolean(refreshToken);
      let userEmail;
      let accountName;

      if (provider === 'dropbox') {
        saveSecureDropboxSession(profileId, {
          refreshToken,
          accessToken,
          expiresAt,
          clientId: resolvedClientId,
        });
        if (refreshToken) {
          hasRefreshToken = true;
        }
      } else if (provider === 'gdrive') {
        const jwtPayload = parseJwtPayloadUnsafe(idToken);
        const info = await fetchGoogleUserInfoOnMain(accessToken);
        userEmail =
          info.userEmail ||
          (jwtPayload && typeof jwtPayload.email === 'string' ? jwtPayload.email.trim() : undefined);
        accountName =
          info.accountName ||
          (jwtPayload && typeof jwtPayload.name === 'string' ? jwtPayload.name.trim() : undefined);

        saveSecureGoogleSession(profileId, {
          refreshToken,
          accessToken,
          expiresAt,
          clientId: resolvedClientId,
          clientSecret: resolvedGoogleSecret,
          scopeMode: driveScopeMode === 'backup' ? 'backup' : 'full',
          userEmail,
          accountName,
        });
        if (refreshToken) {
          hasRefreshToken = true;
        }
      }

      finishWithSuccess({
        accessToken,
        refreshToken: provider === 'dropbox' || provider === 'gdrive' ? undefined : refreshToken,
        hasRefreshToken,
        expiresIn,
        expiresAt,
        idToken,
        userEmail,
        accountEmail: userEmail,
        accountName,
        clientId: resolvedClientId,
        scopeMode: provider === 'gdrive' ? (driveScopeMode === 'backup' ? 'backup' : 'full') : undefined,
        redirectUri: activeRedirectUri,
      });
    };

    const server = http.createServer(async (req, res) => {
      const requestUrl = req.url || '/';
      let parsedUrl;
      let parsedPath = '/';
      try {
        parsedUrl = new URL(requestUrl, 'http://localhost');
        parsedPath = parsedUrl.pathname;
      } catch {
        parsedPath = requestUrl.split('?')[0] || '/';
      }

      if (
        req.method === 'GET' &&
        (parsedPath === '/' || parsedPath === '/callback' || parsedPath === '/callback/')
      ) {
        const queryCode = parsedUrl ? parsedUrl.searchParams.get('code') || '' : '';
        const queryState = parsedUrl ? parsedUrl.searchParams.get('state') || '' : '';
        const queryError = parsedUrl ? parsedUrl.searchParams.get('error') || '' : '';
        const queryErrorDesc = parsedUrl ? parsedUrl.searchParams.get('error_description') || '' : '';

        // Direct PKCE authorization code callback on GET /callback?code=...&state=...
        if (queryCode || queryError) {
          if (state && queryState !== state) {
            const msg = 'OAuth state mismatch. Please retry sign-in from NoteNotes.';
            res.writeHead(400, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              Connection: 'close',
            });
            res.end(buildStaticOAuthResultHtml(false, `${providerLabel} Authorization Failed`, msg));
            finishWithError(new Error(msg));
            return;
          }

          if (queryError) {
            const msg = queryErrorDesc || queryError;
            res.writeHead(400, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              Connection: 'close',
            });
            res.end(buildStaticOAuthResultHtml(false, `${providerLabel} Authorization Failed`, msg));
            finishWithError(new Error(msg));
            return;
          }

          if (queryCode && activeTokenUrl && codeVerifier) {
            try {
              const tokens = await completeCodeExchange(queryCode);
              res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
                Connection: 'close',
              });
              res.end(
                buildStaticOAuthResultHtml(
                  true,
                  'Signed in to NoteNotes',
                  'Signed in to NoteNotes — you can close this tab.'
                )
              );
              await persistAndResolveProviderTokens(tokens);
              return;
            } catch (exErr) {
              const errMsg = exErr instanceof Error ? exErr.message : 'OAuth token exchange failed.';
              res.writeHead(400, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
                Connection: 'close',
              });
              res.end(buildStaticOAuthResultHtml(false, `${providerLabel} Authorization Failed`, errMsg));
              finishWithError(new Error(errMsg));
              return;
            }
          }
        }

        const address = server.address();
        const activePort = typeof address === 'object' && address ? address.port : 0;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(buildGenericOAuthCallbackHtml(activePort, providerLabel));
        return;
      }

      if (req.method === 'POST' && requestUrl.startsWith('/oauth-callback')) {
        let body = '';
        let tooLarge = false;

        req.on('data', (chunk) => {
          body += chunk;
          if (body.length > 65536) {
            tooLarge = true;
            req.destroy();
          }
        });

        req.on('end', async () => {
          if (tooLarge) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
            finishWithError(new Error('OAuth callback payload exceeded limit.'));
            return;
          }

          let parsed = {};
          try {
            parsed = JSON.parse(body || '{}');
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Invalid JSON payload' }));
            finishWithError(new Error('Invalid JSON received from OAuth callback.'));
            return;
          }

          if (state && parsed.state !== state) {
            const msg = 'OAuth state mismatch. Please retry sign-in from NoteNotes.';
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: msg }));
            finishWithError(new Error(msg));
            return;
          }

          if (parsed.error) {
            const msg = parsed.errorDescription || parsed.error;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: msg }));
            finishWithError(new Error(msg));
            return;
          }

          let accessToken = parsed.accessToken || '';
          let refreshToken = undefined;
          let expiresIn = parsed.expiresIn || undefined;
          let idToken = undefined;

          if (!accessToken && parsed.code && activeTokenUrl && codeVerifier) {
            try {
              const tokens = await completeCodeExchange(parsed.code);
              accessToken = tokens.accessToken;
              refreshToken = tokens.refreshToken;
              expiresIn = tokens.expiresIn || expiresIn;
              idToken = tokens.idToken;
            } catch (exErr) {
              const errMsg = exErr instanceof Error ? exErr.message : 'OAuth token exchange failed.';
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: errMsg }));
              finishWithError(new Error(errMsg));
              return;
            }
          }

          if (!accessToken) {
            const errMsg = `No access token received from ${providerLabel}.`;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: errMsg }));
            finishWithError(new Error(errMsg));
            return;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          await persistAndResolveProviderTokens({ accessToken, refreshToken, expiresIn, idToken });
        });
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      try {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        server.close();
      } catch {
        // Ignore
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    };

    const finishWithSuccess = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const finishWithError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    listenOnPreferredPort(server, resolvedPreferredPorts, providerLabel)
      .then(() => {
        const address = server.address();
        if (!address || typeof address !== 'object') {
          finishWithError(new Error('Failed to bind temporary localhost OAuth callback server.'));
          return;
        }

        const port = address.port;
        const redirectPath =
          provider === 'dropbox' || provider === 'gdrive' ? DROPBOX_OAUTH_CALLBACK_PATH : '';
        activeRedirectUri = `http://localhost:${port}${redirectPath}`;

        let authUrl;
        if (provider === 'onedrive') {
          authUrl = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
          authUrl.searchParams.set('client_id', resolvedClientId);
          authUrl.searchParams.set('redirect_uri', activeRedirectUri);
          authUrl.searchParams.set('scope', 'Files.ReadWrite.All offline_access User.Read');
          authUrl.searchParams.set('state', state || '');
          if (codeChallenge) {
            authUrl.searchParams.set('response_type', 'code');
            authUrl.searchParams.set('response_mode', 'query');
            authUrl.searchParams.set('code_challenge', codeChallenge);
            authUrl.searchParams.set('code_challenge_method', 'S256');
            activeTokenUrl = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
          } else {
            authUrl.searchParams.set('response_type', 'token');
          }
        } else if (provider === 'dropbox') {
          authUrl = new URL('https://www.dropbox.com/oauth2/authorize');
          authUrl.searchParams.set('client_id', resolvedClientId);
          authUrl.searchParams.set('redirect_uri', activeRedirectUri);
          authUrl.searchParams.set('state', state || '');
          if (codeChallenge) {
            authUrl.searchParams.set('response_type', 'code');
            authUrl.searchParams.set('token_access_type', 'offline');
            authUrl.searchParams.set('code_challenge', codeChallenge);
            authUrl.searchParams.set('code_challenge_method', 'S256');
            activeTokenUrl = 'https://api.dropboxapi.com/oauth2/token';
          } else {
            authUrl.searchParams.set('response_type', 'token');
          }
        } else {
          authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
          const requestedScope = Array.isArray(scopes)
            ? scopes.map((s) => String(s || '').trim()).filter(Boolean).join(' ')
            : typeof scopes === 'string'
            ? scopes.trim()
            : '';
          const scope =
            requestedScope ||
            (driveScopeMode === 'backup'
              ? 'https://www.googleapis.com/auth/drive.file openid email profile'
              : 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.file openid email profile');
          authUrl.searchParams.set('client_id', resolvedClientId || GOOGLE_OAUTH_CLIENT_ID);
          authUrl.searchParams.set('redirect_uri', activeRedirectUri);
          authUrl.searchParams.set('scope', scope);
          authUrl.searchParams.set('include_granted_scopes', 'true');
          authUrl.searchParams.set('prompt', 'consent');
          if (state) authUrl.searchParams.set('state', state);
          if (codeChallenge) {
            authUrl.searchParams.set('response_type', 'code');
            authUrl.searchParams.set('access_type', 'offline');
            authUrl.searchParams.set('code_challenge', codeChallenge);
            authUrl.searchParams.set('code_challenge_method', 'S256');
            activeTokenUrl = 'https://oauth2.googleapis.com/token';
          } else {
            authUrl.searchParams.set('response_type', 'token');
          }
        }

        const timeoutMs = provider === 'dropbox' ? 2 * 60 * 1000 : 3 * 60 * 1000;
        timeoutId = setTimeout(() => {
          finishWithError(
            new Error(
              `${providerLabel} sign-in timed out after ${provider === 'dropbox' ? '2' : '3'} minutes. Please try again.`
            )
          );
        }, timeoutMs);

        shell.openExternal(authUrl.toString()).catch((err) => {
          finishWithError(err);
        });
      })
      .catch((err) => {
        finishWithError(err);
      });
  });
}

ipcMain.handle('auth:google-sign-in', async (_event, scopes) => {
  return runGoogleOAuthFlow(scopes);
});

ipcMain.handle('auth:oauth-capture', async (_event, options) => {
  return runGenericOAuthCapture(options);
});

ipcMain.handle('auth:dropbox-refresh-token', async (_event, payload) => {
  const profileId = payload && typeof payload.profileId === 'string' ? payload.profileId : 'default';
  const clientId = payload && typeof payload.clientId === 'string' ? payload.clientId : undefined;
  return refreshDropboxAccessTokenOnMain(profileId, clientId);
});

ipcMain.handle('auth:dropbox-token-status', async (_event, profileId) => {
  const stored = readSecureDropboxSession(profileId);
  return {
    hasRefreshToken: Boolean(stored && stored.refreshToken),
    clientId: (stored && stored.clientId) || DEFAULT_DROPBOX_APP_KEY,
    safeStorageAvailable: safeStorage.isEncryptionAvailable(),
  };
});

ipcMain.handle('auth:dropbox-get-session', async (_event, profileId) => {
  const stored = readSecureDropboxSession(profileId);
  if (!stored) {
    return {
      hasRefreshToken: false,
      clientId: DEFAULT_DROPBOX_APP_KEY,
      safeStorageAvailable: safeStorage.isEncryptionAvailable(),
    };
  }
  return {
    accessToken: stored.accessToken || '',
    expiresAt: stored.expiresAt,
    hasRefreshToken: Boolean(stored.refreshToken),
    clientId: stored.clientId || DEFAULT_DROPBOX_APP_KEY,
    accountName: stored.accountName || '',
    accountEmail: stored.accountEmail || '',
    safeStorageAvailable: safeStorage.isEncryptionAvailable(),
  };
});

ipcMain.handle('auth:dropbox-save-session', async (_event, payload) => {
  if (!payload || typeof payload !== 'object') return { ok: false };
  const saved = saveSecureDropboxSession(payload.profileId, {
    accessToken: payload.accessToken,
    expiresAt: payload.expiresAt,
    refreshToken: payload.refreshToken,
    clientId: payload.clientId,
    accountName: payload.accountName,
    accountEmail: payload.accountEmail,
  });
  return { ok: true, encrypted: saved };
});

ipcMain.handle('auth:dropbox-clear-token', async (_event, profileId) => {
  clearSecureDropboxSession(profileId);
  return { ok: true };
});

ipcMain.handle('auth:google-refresh-token', async (_event, payload) => {
  const profileId = payload && typeof payload.profileId === 'string' ? payload.profileId : 'default';
  const clientId = payload && typeof payload.clientId === 'string' ? payload.clientId : undefined;
  const clientSecret =
    payload && typeof payload.clientSecret === 'string' ? payload.clientSecret : undefined;
  return refreshGoogleAccessTokenOnMain(profileId, clientId, clientSecret);
});

ipcMain.handle('auth:google-oauth-start', async (_event, options) => {
  return runGenericOAuthCapture({ ...(options || {}), provider: 'gdrive' });
});

ipcMain.handle('auth:google-oauth-refresh', async (_event, payload) => {
  const profileId = payload && typeof payload.profileId === 'string' ? payload.profileId : 'default';
  const clientId = payload && typeof payload.clientId === 'string' ? payload.clientId : undefined;
  const clientSecret =
    payload && typeof payload.clientSecret === 'string' ? payload.clientSecret : undefined;
  return refreshGoogleAccessTokenOnMain(profileId, clientId, clientSecret);
});

ipcMain.handle('auth:google-token-status', async (_event, profileId) => {
  const stored = readSecureGoogleSession(profileId);
  return {
    hasRefreshToken: Boolean(stored && stored.refreshToken),
    clientId: (stored && stored.clientId) || GOOGLE_OAUTH_CLIENT_ID,
    scopeMode: (stored && stored.scopeMode) || 'backup',
    safeStorageAvailable: safeStorage.isEncryptionAvailable(),
  };
});

ipcMain.handle('auth:google-get-session', async (_event, profileId) => {
  const stored = readSecureGoogleSession(profileId);
  if (!stored) {
    return {
      hasRefreshToken: false,
      clientId: GOOGLE_OAUTH_CLIENT_ID,
      scopeMode: 'backup',
      safeStorageAvailable: safeStorage.isEncryptionAvailable(),
    };
  }
  return {
    accessToken: stored.accessToken || '',
    expiresAt: stored.expiresAt,
    hasRefreshToken: Boolean(stored.refreshToken),
    clientId: stored.clientId || GOOGLE_OAUTH_CLIENT_ID,
    scopeMode: stored.scopeMode || 'backup',
    userEmail: stored.userEmail || '',
    accountName: stored.accountName || '',
    safeStorageAvailable: safeStorage.isEncryptionAvailable(),
  };
});

ipcMain.handle('auth:google-save-session', async (_event, payload) => {
  if (!payload || typeof payload !== 'object') return { ok: false };
  const saved = saveSecureGoogleSession(payload.profileId, {
    accessToken: payload.accessToken,
    expiresAt: payload.expiresAt,
    refreshToken: payload.refreshToken,
    clientId: payload.clientId,
    scopeMode: payload.scopeMode,
    userEmail: payload.userEmail,
    accountName: payload.accountName,
  });
  return { ok: true, encrypted: saved };
});

ipcMain.handle('auth:google-clear-token', async (_event, profileId) => {
  clearSecureGoogleSession(profileId);
  return { ok: true };
});

ipcMain.handle('shell:open-external', async (_event, url) => {
  if (!isSafeExternalUrl(url)) {
    throw new Error('Blocked unsafe external URL.');
  }
  await shell.openExternal(url);
});

ipcMain.handle('dialog:import-local-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null;
  }
  const rootDir = result.filePaths[0];
  const entries = [];

  async function walk(dir, relPrefix = '') {
    const list = await fs.readdir(dir, { withFileTypes: true });
    for (const item of list) {
      const fullPath = path.join(dir, item.name);
      const relPath = relPrefix ? path.posix.join(relPrefix, item.name) : item.name;
      if (item.isDirectory()) {
        if (item.name.startsWith('.')) continue;
        await walk(fullPath, relPath);
      } else if (item.isFile()) {
        if (item.name.startsWith('.')) continue;
        const ext = path.extname(item.name).toLowerCase();
        if (['.md', '.markdown', '.txt', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'].includes(ext)) {
          const isText = ['.md', '.markdown', '.txt'].includes(ext);
          if (isText) {
            const content = await fs.readFile(fullPath, 'utf8');
            entries.push({ relativePath: relPath, name: item.name, type: 'text', content });
          } else {
            const buf = await fs.readFile(fullPath);
            const base64 = buf.toString('base64');
            const mimeType = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : ext === '.webp' ? 'image/webp' : ext === '.svg' ? 'image/svg+xml' : 'image/png';
            entries.push({ relativePath: relPath, name: item.name, type: 'image', mimeType, base64 });
          }
        }
      }
    }
  }

  await walk(rootDir);
  return { rootName: path.basename(rootDir), entries };
});

ipcMain.handle('app:get-version', () => app.getVersion());

ipcMain.handle('perf:get-settings', () => ({
  disableHardwareAcceleration: Boolean(perfSettings.disableHardwareAcceleration),
}));

ipcMain.handle('perf:set-hardware-acceleration', (_event, disabled) => {
  const nextDisabled = Boolean(disabled);
  perfSettings = { ...perfSettings, disableHardwareAcceleration: nextDisabled };
  savePerfSettingsSync(perfSettings);
  return {
    ok: true,
    disableHardwareAcceleration: nextDisabled,
    restartRequired: true,
  };
});

ipcMain.handle('app:relaunch', () => {
  isQuitting = true;
  try {
    saveAppStateToDisk();
  } catch {
    // Best-effort state flush before relaunch
  }
  app.relaunch();
  app.exit(0);
  return { ok: true };
});

ipcMain.handle('tray:get-settings', () => ({ ...traySettings }));

ipcMain.handle('tray:set-settings', (_event, nextSettings) => {
  if (nextSettings && typeof nextSettings === 'object') {
    traySettings = {
      minimizeToTray:
        typeof nextSettings.minimizeToTray === 'boolean'
          ? nextSettings.minimizeToTray
          : traySettings.minimizeToTray,
      quickNoteGlobalShortcut:
        typeof nextSettings.quickNoteGlobalShortcut === 'boolean'
          ? nextSettings.quickNoteGlobalShortcut
          : traySettings.quickNoteGlobalShortcut,
      quickNoteShortcut:
        typeof nextSettings.quickNoteShortcut === 'string'
          ? nextSettings.quickNoteShortcut.trim()
          : traySettings.quickNoteShortcut,
    };
    saveTraySettingsToDisk();
    updateSystemTrayMenu();
    const shortcutResult = syncQuickNoteGlobalShortcut();
    return {
      ok: shortcutResult.ok,
      error: shortcutResult.error,
      settings: { ...traySettings },
    };
  }
  return { ok: true, settings: { ...traySettings } };
});

ipcMain.handle('quick-note:open', () => {
  openOrFocusQuickNoteWindow();
});

ipcMain.handle('quick-note:close', () => {
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    quickNoteWindow.close();
  }
});

ipcMain.handle('quick-note:set-always-on-top', (_event, pinned) => {
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    try {
      quickNoteWindow.setAlwaysOnTop(Boolean(pinned));
    } catch {
      // Ignore Wayland/compositor restrictions on always-on-top
    }
  }
});

ipcMain.handle('quick-note:set-opacity', (_event, opacity, persist = true) => {
  const clamped = clampQuickNoteOpacity(opacity);
  if (persist !== false) {
    quickNoteOpacity = clamped;
    saveQuickNotePrefsToDisk();
  }
  safeSetQuickNoteOpacity(clamped);
  return clamped;
});

ipcMain.handle('quick-note:notify-saved', (_event, payload) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('vault:note-external-update', payload);
  }
});

ipcMain.on('profile:get-active-sync', (event) => {
  event.returnValue = appState.activeProfileId || 'default';
});

ipcMain.on('profile:get-app-state-sync', (event) => {
  event.returnValue = {
    activeProfileId: appState.activeProfileId || 'default',
    activeProfileUpdatedAt: appState.activeProfileUpdatedAt || 0,
    profiles: Array.isArray(appState.profiles) ? appState.profiles : null,
  };
});

ipcMain.on('profile:set-active-sync', (event, payload) => {
  const updated = applyAppStateUpdate(payload, event.sender.id);
  event.returnValue = updated.activeProfileId;
});

ipcMain.on('profile:set-active', (event, payload) => {
  applyAppStateUpdate(payload, event.sender.id);
});

ipcMain.handle('profile:get-active', () => appState.activeProfileId || 'default');

ipcMain.handle('profile:get-app-state', () => ({
  activeProfileId: appState.activeProfileId || 'default',
  activeProfileUpdatedAt: appState.activeProfileUpdatedAt || 0,
  profiles: Array.isArray(appState.profiles) ? appState.profiles : null,
}));

ipcMain.handle('profile:set-active', (event, payload) => {
  const updated = applyAppStateUpdate(payload, event.sender.id);
  return updated.activeProfileId;
});

ipcMain.handle('profile:set-registry', (_event, profiles) => {
  if (Array.isArray(profiles) && profiles.length > 0) {
    appState = {
      ...appState,
      profiles,
    };
    saveAppStateToDisk();
  }
  return { ok: true };
});

ipcMain.handle('window:open-main', () => {
  showAndFocusMainWindow();
});

ipcMain.handle('window:is-hidden-to-tray', () => Boolean(isMainWindowHiddenToTray));

function getAutoStartEnabled() {
  try {
    const loginSettings = app.getLoginItemSettings(
      process.platform === 'win32'
        ? { path: process.execPath, args: ['--hidden'] }
        : { args: ['--hidden'] }
    );
    return Boolean(loginSettings && loginSettings.openAtLogin);
  } catch {
    return false;
  }
}

ipcMain.handle('get-auto-start', () => {
  return { enabled: getAutoStartEnabled() };
});

ipcMain.handle('set-auto-start', (_event, enabled) => {
  const nextEnabled = Boolean(enabled);
  try {
    if (process.platform === 'win32') {
      app.setLoginItemSettings({
        openAtLogin: nextEnabled,
        path: process.execPath,
        args: nextEnabled ? ['--hidden'] : [],
      });
      if (!nextEnabled) {
        app.setLoginItemSettings({
          openAtLogin: false,
          path: process.execPath,
          args: ['--hidden'],
        });
      }
    } else {
      app.setLoginItemSettings({
        openAtLogin: nextEnabled,
        args: nextEnabled ? ['--hidden'] : [],
      });
    }
  } catch {
    // Ignore login-item registration errors on unsupported environments
  }
  return { enabled: getAutoStartEnabled() };
});

let hasScheduledStartupUpdateCheck = false;
let startupUpdateCheckTimer = null;
let isAutoUpdaterConfigured = false;

function normalizeUpdaterReleaseNotes(rawNotes) {
  if (typeof rawNotes === 'string') {
    return rawNotes.trim();
  }
  if (Array.isArray(rawNotes)) {
    return rawNotes
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        if (entry && typeof entry === 'object' && typeof entry.note === 'string') {
          return entry.note.trim();
        }
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
  }
  return '';
}

function formatUpdaterErrorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err || '');
  const lower = raw.toLowerCase();
  if (
    lower.includes('err_internet_disconnected') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('network error') ||
    lower.includes('offline')
  ) {
    return 'Unable to reach GitHub Releases. Please check your internet connection.';
  }
  if (
    lower.includes('404') ||
    lower.includes('cannot find latest.yml') ||
    lower.includes('no published versions') ||
    lower.includes('release not found')
  ) {
    return 'No published update release was found yet on GitHub.';
  }
  return raw || 'Unable to check for updates right now.';
}

function sendUpdaterStatus(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send('updater:status', payload);
    } catch {
      // Ignore send errors during teardown
    }
  }
}

function scheduleStartupUpdateCheck() {
  if (hasScheduledStartupUpdateCheck) return;
  if (!autoUpdater || !app.isPackaged) return;
  hasScheduledStartupUpdateCheck = true;

  startupUpdateCheckTimer = setTimeout(() => {
    startupUpdateCheckTimer = null;
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    autoUpdater.checkForUpdates().catch((err) => {
      sendUpdaterStatus({
        status: 'error',
        message: formatUpdaterErrorMessage(err),
      });
    });
  }, 5000);
}

function setupAutoUpdater() {
  if (!autoUpdater || isAutoUpdaterConfigured) return;
  isAutoUpdaterConfigured = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  if (!app.isPackaged) {
    return;
  }

  autoUpdater.on('checking-for-update', () => {
    sendUpdaterStatus({ status: 'checking' });
  });

  autoUpdater.on('update-available', (info) => {
    sendUpdaterStatus({
      status: 'available',
      version: info?.version || '',
      releaseDate: info?.releaseDate || '',
      releaseNotes: normalizeUpdaterReleaseNotes(info?.releaseNotes),
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    sendUpdaterStatus({
      status: 'not-available',
      version: info?.version || app.getVersion(),
    });
  });

  autoUpdater.on('download-progress', (progress) => {
    sendUpdaterStatus({
      status: 'downloading',
      percent:
        typeof progress?.percent === 'number'
          ? Math.max(0, Math.min(100, Math.round(progress.percent)))
          : 0,
      transferred: typeof progress?.transferred === 'number' ? progress.transferred : 0,
      total: typeof progress?.total === 'number' ? progress.total : 0,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    sendUpdaterStatus({
      status: 'downloaded',
      version: info?.version || '',
    });
  });

  autoUpdater.on('error', (err) => {
    sendUpdaterStatus({
      status: 'error',
      message: formatUpdaterErrorMessage(err),
    });
  });
}

function quitAndInstallDesktopUpdate() {
  isQuitting = true;
  saveAppStateToDisk();
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    try {
      quickNoteWindow.close();
    } catch {
      // Ignore quick note teardown errors
    }
  }
  if (autoUpdater && app.isPackaged) {
    try {
      // isSilent = false, isForceRunAfter = true: relaunches NoteNotes automatically after install
      autoUpdater.quitAndInstall(false, true);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: formatUpdaterErrorMessage(err),
      };
    }
  }
  return {
    ok: false,
    error: 'Preview mode — updates disabled',
  };
}

ipcMain.handle('updater:check', async () => {
  if (!autoUpdater || !app.isPackaged) {
    return {
      supported: false,
      status: 'preview',
      message: 'Preview mode — updates disabled',
    };
  }
  try {
    const result = await autoUpdater.checkForUpdates();
    const info = result?.updateInfo;
    return {
      supported: true,
      updateInfo: info
        ? {
            version: info.version || '',
            releaseDate: info.releaseDate || '',
            releaseNotes: normalizeUpdaterReleaseNotes(info.releaseNotes),
          }
        : null,
    };
  } catch (err) {
    const message = formatUpdaterErrorMessage(err);
    sendUpdaterStatus({ status: 'error', message });
    return {
      supported: true,
      status: 'error',
      error: message,
      message,
    };
  }
});

ipcMain.handle('updater:download', async () => {
  if (!autoUpdater || !app.isPackaged) {
    return { ok: false, error: 'Preview mode — updates disabled' };
  }
  try {
    await autoUpdater.downloadUpdate();
    return { ok: true };
  } catch (err) {
    const message = formatUpdaterErrorMessage(err);
    sendUpdaterStatus({ status: 'error', message });
    return {
      ok: false,
      error: message,
    };
  }
});

ipcMain.handle('updater:install', () => {
  return quitAndInstallDesktopUpdate();
});

ipcMain.handle('updater:quit-and-install', () => {
  return quitAndInstallDesktopUpdate();
});

const MAX_LOCAL_PLUGIN_FILE_BYTES = 1024 * 1024; // 1 MB per plugin file

function getUserPluginsDir() {
  return path.join(app.getPath('userData'), 'plugins');
}

function resolveConfinedPath(baseDir, targetRelative) {
  if (typeof targetRelative !== 'string' || !targetRelative.trim()) return null;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetRelative.trim());
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

async function readTextFileBounded(filePath) {
  const stat = await fs.stat(filePath);
  if (!stat.isFile() || stat.size > MAX_LOCAL_PLUGIN_FILE_BYTES) {
    throw new Error('Plugin file exceeds size limit or is not a regular file.');
  }
  return fs.readFile(filePath, 'utf8');
}

ipcMain.handle('plugins:get-directory', async () => {
  const pluginsDir = getUserPluginsDir();
  await fs.mkdir(pluginsDir, { recursive: true });
  return { path: pluginsDir };
});

ipcMain.handle('plugins:open-directory', async () => {
  const pluginsDir = getUserPluginsDir();
  try {
    await fs.mkdir(pluginsDir, { recursive: true });
    const errStr = await shell.openPath(pluginsDir);
    if (errStr) {
      return { ok: false, path: pluginsDir, error: errStr };
    }
    return { ok: true, path: pluginsDir };
  } catch (err) {
    return {
      ok: false,
      path: pluginsDir,
      error: err instanceof Error ? err.message : 'Unable to open plugins folder.',
    };
  }
});

ipcMain.handle('plugins:list-local-dir', async () => {
  const pluginsDir = getUserPluginsDir();
  await fs.mkdir(pluginsDir, { recursive: true });
  const entries = await fs.readdir(pluginsDir, { withFileTypes: true });
  const results = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const entryPath = resolveConfinedPath(pluginsDir, entry.name);
    if (!entryPath) continue;

    if (entry.isDirectory()) {
      try {
        const manifestPath = resolveConfinedPath(entryPath, 'manifest.json');
        if (!manifestPath || !fsSync.existsSync(manifestPath)) continue;
        const manifestRaw = await readTextFileBounded(manifestPath);
        const manifest = JSON.parse(manifestRaw);
        if (!manifest || typeof manifest !== 'object') continue;

        let code = undefined;
        const mainRel =
          typeof manifest.main === 'string' && manifest.main.trim() ? manifest.main.trim() : 'main.js';
        const mainPath = resolveConfinedPath(entryPath, mainRel);
        if (mainPath && fsSync.existsSync(mainPath)) {
          code = await readTextFileBounded(mainPath);
        }

        let css = typeof manifest.css === 'string' && !manifest.css.endsWith('.css') ? manifest.css : undefined;
        const cssRel =
          typeof manifest.css === 'string' && manifest.css.trim().endsWith('.css')
            ? manifest.css.trim()
            : 'styles.css';
        const cssPath = resolveConfinedPath(entryPath, cssRel);
        if (cssPath && fsSync.existsSync(cssPath)) {
          css = await readTextFileBounded(cssPath);
        }

        results.push({
          folderName: entry.name,
          manifest,
          code,
          css,
        });
      } catch {
        // Skip unreadable or malformed plugin folder
      }
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ext !== '.js' && ext !== '.json') continue;
      try {
        const content = await readTextFileBounded(entryPath);
        if (ext === '.json') {
          const parsed = JSON.parse(content);
          if (parsed && typeof parsed === 'object') {
            results.push({
              folderName: entry.name,
              manifest: parsed.manifest && typeof parsed.manifest === 'object' ? parsed.manifest : parsed,
              code: typeof parsed.code === 'string' ? parsed.code : undefined,
              css: typeof parsed.css === 'string' ? parsed.css : undefined,
            });
          }
        } else {
          const baseName = path.basename(entry.name, '.js');
          results.push({
            folderName: entry.name,
            manifest: { id: baseName, name: baseName },
            code: content,
          });
        }
      } catch {
        // Skip unreadable plugin file
      }
    }
  }

  return results;
});

ipcMain.handle('plugins:install-local-dir', async (_event, payload) => {
  if (!payload || typeof payload !== 'object' || !payload.manifest || typeof payload.manifest !== 'object') {
    return { ok: false, error: 'Invalid plugin package payload.' };
  }
  const rawId = String(payload.manifest.id || payload.manifest.name || '').trim().toLowerCase();
  const safeId = rawId
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  if (!safeId || safeId === '.' || safeId === '..') {
    return { ok: false, error: 'Invalid plugin ID.' };
  }

  const pluginsDir = getUserPluginsDir();
  await fs.mkdir(pluginsDir, { recursive: true });
  const targetDir = resolveConfinedPath(pluginsDir, safeId);
  if (!targetDir) {
    return { ok: false, error: 'Invalid plugin installation path.' };
  }

  try {
    const manifestJson = JSON.stringify(payload.manifest, null, 2);
    if (Buffer.byteLength(manifestJson, 'utf8') > MAX_LOCAL_PLUGIN_FILE_BYTES) {
      return { ok: false, error: 'Plugin manifest exceeds 1 MB limit.' };
    }
    if (typeof payload.code === 'string' && Buffer.byteLength(payload.code, 'utf8') > MAX_LOCAL_PLUGIN_FILE_BYTES) {
      return { ok: false, error: 'Plugin script exceeds 1 MB limit.' };
    }
    if (typeof payload.css === 'string' && Buffer.byteLength(payload.css, 'utf8') > MAX_LOCAL_PLUGIN_FILE_BYTES) {
      return { ok: false, error: 'Plugin stylesheet exceeds 1 MB limit.' };
    }

    await fs.mkdir(targetDir, { recursive: true });
    const manifestPath = resolveConfinedPath(targetDir, 'manifest.json');
    if (!manifestPath) {
      return { ok: false, error: 'Invalid manifest file path.' };
    }
    await fs.writeFile(manifestPath, manifestJson, 'utf8');

    const mainFileName =
      typeof payload.manifest.main === 'string' &&
      payload.manifest.main.trim() &&
      !payload.manifest.main.includes('/') &&
      !payload.manifest.main.includes('\\') &&
      !payload.manifest.main.includes('..')
        ? payload.manifest.main.trim()
        : 'main.js';
    const mainPath = resolveConfinedPath(targetDir, mainFileName);
    if (mainPath) {
      if (typeof payload.code === 'string') {
        await fs.writeFile(mainPath, payload.code, 'utf8');
      } else if (fsSync.existsSync(mainPath)) {
        await fs.rm(mainPath, { force: true });
      }
    }

    const cssFileName =
      typeof payload.manifest.css === 'string' &&
      payload.manifest.css.trim().endsWith('.css') &&
      !payload.manifest.css.includes('/') &&
      !payload.manifest.css.includes('\\') &&
      !payload.manifest.css.includes('..')
        ? payload.manifest.css.trim()
        : 'styles.css';
    const cssPath = resolveConfinedPath(targetDir, cssFileName);
    if (cssPath) {
      if (typeof payload.css === 'string' && payload.css.trim()) {
        await fs.writeFile(cssPath, payload.css, 'utf8');
      } else if (fsSync.existsSync(cssPath)) {
        await fs.rm(cssPath, { force: true });
      }
    }

    return { ok: true, folderName: safeId, path: targetDir };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to write plugin files to disk.',
    };
  }
});

ipcMain.handle('plugins:remove-local-dir', async (_event, folderName) => {
  const pluginsDir = getUserPluginsDir();
  const targetPath = resolveConfinedPath(pluginsDir, folderName);
  if (!targetPath) {
    return { ok: false, error: 'Invalid plugin folder path.' };
  }
  try {
    await fs.rm(targetPath, { recursive: true, force: true });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to remove plugin folder.',
    };
  }
});

if (hasSingleInstanceLock) {
  app.on('second-instance', () => {
    showAndFocusMainWindow();
  });

  app.whenReady().then(() => {
    loadAppStateFromDisk();
    loadTraySettingsFromDisk();
    loadQuickNotePrefsFromDisk();
    setupAutoUpdater();
    const startHidden = wasLaunchedHiddenAtLogin() && traySettings.minimizeToTray;
    createSystemTray();
    createMainWindow({ startHidden });
    syncQuickNoteGlobalShortcut();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      } else {
        showAndFocusMainWindow();
      }
    });
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  if (startupUpdateCheckTimer) {
    clearTimeout(startupUpdateCheckTimer);
    startupUpdateCheckTimer = null;
  }
  saveAppStateToDisk();
});

app.on('will-quit', () => {
  try {
    globalShortcut.unregisterAll();
  } catch {
    // Ignore globalShortcut cleanup errors
  }
});

app.on('window-all-closed', () => {
  if (
    process.platform !== 'darwin' &&
    (!traySettings.minimizeToTray || !tray || isQuitting || !mainWindow)
  ) {
    app.quit();
  }
});
