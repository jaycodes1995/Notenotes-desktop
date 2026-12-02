const { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, globalShortcut, nativeImage } = require('electron');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');

const GOOGLE_OAUTH_CLIENT_ID =
  '107223030727-tf1ealerg1d4rjimj1t88tefvltjj83c.apps.googleusercontent.com';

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
let traySettings = { ...DEFAULT_TRAY_SETTINGS };
let registeredQuickNoteAccelerator = null;
let appState = {
  activeProfileId: 'default',
  activeProfileUpdatedAt: 0,
  profiles: null,
};

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

function getTraySettingsFilePath() {
  return path.join(app.getPath('userData'), 'notenotes-tray-settings.json');
}

function getAppStateFilePath() {
  return path.join(app.getPath('userData'), 'app-state.json');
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

function loadAppIconImage() {
  const resPath = process.resourcesPath || '';
  const possiblePaths = [
    path.join(resPath, 'build', 'icon.ico'),
    path.join(resPath, 'build', 'icon.png'),
    path.join(resPath, 'icon.ico'),
    path.join(resPath, 'icon.png'),
    path.join(__dirname, '../build/icon.ico'),
    path.join(__dirname, '../build/icon.png'),
    path.join(__dirname, '../dist/icon.ico'),
    path.join(__dirname, '../dist/icon.png'),
    path.join(__dirname, '../public/icon.ico'),
    path.join(__dirname, '../public/icon.png'),
  ];

  for (const p of possiblePaths) {
    try {
      if (p && fsSync.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        if (img && !img.isEmpty()) {
          return img.resize({ width: 16, height: 16 });
        }
      }
    } catch {
      // Ignore
    }
  }

  // Fallback 32x32 cyan N badge DataURL
  const fallbackPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAABMSURBVHgB7dJBDQAwDAPBUf8uHwRzXwR76H15M8w0mU8w2Yn7M5qNsO3ODNvN3L3bLdvt2w/b7cfN9vuJ+zf839l/AHs6T5tT+eX5AAAAAElFTkSuQmCC';
  try {
    const fallback = nativeImage.createFromDataURL(fallbackPng);
    if (fallback && !fallback.isEmpty()) {
      return fallback.resize({ width: 16, height: 16 });
    }
  } catch {
    // Ignore
  }

  return nativeImage.createEmpty();
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'NoteNotes',
    icon: path.join(__dirname, '../build/icon.ico'),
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

  mainWindow.on('close', (event) => {
    saveAppStateToDisk();
    if (!isQuitting && traySettings.minimizeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function openOrFocusQuickNoteWindow() {
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    if (!quickNoteWindow.isVisible()) quickNoteWindow.show();
    if (quickNoteWindow.isMinimized()) quickNoteWindow.restore();
    quickNoteWindow.focus();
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
    title: 'NoteNotes — Quick Note',
    icon: path.join(__dirname, '../build/icon.ico'),
    backgroundColor: '#09090b',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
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
  try {
    const icon = loadAppIconImage();
    tray = new Tray(icon);
    tray.setToolTip('NoteNotes — Click to open');
    tray.setContextMenu(buildTrayContextMenu());
    tray.on('click', () => {
      toggleMainWindowVisibility();
    });
  } catch {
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

function buildOAuthCallbackHtml(port) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>NoteNotes Sign-In</title>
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
      max-width: 420px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
    }
    h2 { margin: 0 0 10px; font-size: 20px; color: #22d3ee; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: #a1a1aa; }
  </style>
</head>
<body>
  <div class="card">
    <h2 id="title">Completing Google Sign-In...</h2>
    <p id="message">Sending authentication response back to NoteNotes.</p>
  </div>
  <script>
    (function () {
      var titleEl = document.getElementById('title');
      var msgEl = document.getElementById('message');
      try {
        var hashParams = new URLSearchParams(window.location.hash ? window.location.hash.slice(1) : '');
        var queryParams = new URLSearchParams(window.location.search || '');
        var payload = {
          idToken: hashParams.get('id_token') || queryParams.get('id_token') || '',
          accessToken: hashParams.get('access_token') || queryParams.get('access_token') || '',
          error: hashParams.get('error') || queryParams.get('error') || '',
          errorDescription: hashParams.get('error_description') || queryParams.get('error_description') || ''
        };
        fetch('http://localhost:${port}/callback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        })
          .then(function (res) {
            if (!res.ok) throw new Error('Callback rejected with HTTP ' + res.status);
            if (payload.error || !payload.idToken) {
              titleEl.textContent = 'Google Sign-In Failed';
              titleEl.style.color = '#f87171';
              msgEl.textContent = payload.errorDescription || payload.error || 'Missing ID token.';
            } else {
              titleEl.textContent = 'Signed in to NoteNotes';
              msgEl.textContent = 'You can close this browser tab and return to the app.';
            }
          })
          .catch(function (err) {
            titleEl.textContent = 'Sign-In Callback Error';
            titleEl.style.color = '#f87171';
            msgEl.textContent = err && err.message ? err.message : 'Could not communicate with NoteNotes.';
          });
      } catch (err) {
        titleEl.textContent = 'Sign-In Error';
        titleEl.style.color = '#f87171';
        msgEl.textContent = err && err.message ? err.message : 'Unexpected browser callback error.';
      }
    })();
  </script>
</body>
</html>`;
}

function runGoogleOAuthFlow(rawScopes) {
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
        res.end(buildOAuthCallbackHtml(activePort));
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

          if (parsed.error || !parsed.idToken) {
            const msg =
              parsed.errorDescription ||
              parsed.error ||
              'Missing ID token from Google sign-in.';
            finishWithError(new Error(msg));
            return;
          }

          finishWithSuccess({
            idToken: parsed.idToken,
            accessToken: parsed.accessToken || null,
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
      const redirectUri = `http://localhost:${port}`;
      const nonce = crypto.randomUUID();
      const allScopes = ['openid', 'email', 'profile', ...scopes].join(' ');

      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.searchParams.set('client_id', GOOGLE_OAUTH_CLIENT_ID);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'id_token token');
      authUrl.searchParams.set('scope', allScopes);
      authUrl.searchParams.set('nonce', nonce);
      authUrl.searchParams.set('prompt', 'consent');

      timeoutId = setTimeout(() => {
        finishWithError(new Error('Google sign-in timed out after 3 minutes. Please try again.'));
      }, 3 * 60 * 1000);

      shell.openExternal(authUrl.toString()).catch((err) => {
        finishWithError(err);
      });
    });
  });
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
              titleEl.textContent = '${providerName} Connected';
              msgEl.textContent = 'Token saved securely to NoteNotes. You can close this tab now.';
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

function listenOnPreferredPort(server, preferredPorts) {
  const ports = Array.isArray(preferredPorts) && preferredPorts.length > 0 ? [...preferredPorts] : [0];
  return new Promise((resolve, reject) => {
    const tryNext = () => {
      const nextPort = ports.length > 0 ? ports.shift() : 0;
      const onError = (err) => {
        if (ports.length > 0 && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
          tryNext();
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
    provider,
    clientId,
    state,
    driveScopeMode = 'full',
    codeChallenge,
    codeVerifier,
    preferredPorts = [0],
  } = options || {};

  const providerLabel =
    provider === 'onedrive' ? 'OneDrive' : provider === 'dropbox' ? 'Dropbox' : 'Google Drive';

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId = null;
    let activeRedirectUri = '';
    let activeTokenUrl = '';

    const server = http.createServer((req, res) => {
      const requestUrl = req.url || '/';

      if (req.method === 'GET' && (requestUrl === '/' || requestUrl.startsWith('/?'))) {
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

          if (!accessToken && parsed.code && activeTokenUrl && codeVerifier) {
            try {
              const tokenRes = await fetch(activeTokenUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                  client_id: clientId,
                  grant_type: 'authorization_code',
                  code: parsed.code,
                  redirect_uri: activeRedirectUri,
                  code_verifier: codeVerifier,
                }).toString(),
              });
              const tokenData = await tokenRes.json().catch(() => ({}));
              if (!tokenRes.ok || !tokenData.access_token) {
                const errMsg =
                  tokenData.error_description ||
                  tokenData.error ||
                  `Token exchange failed (HTTP ${tokenRes.status}).`;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: errMsg }));
                finishWithError(new Error(errMsg));
                return;
              }
              accessToken = tokenData.access_token;
              refreshToken = tokenData.refresh_token || undefined;
              expiresIn = tokenData.expires_in || expiresIn;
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
          finishWithSuccess({
            accessToken,
            refreshToken,
            expiresIn,
            redirectUri: activeRedirectUri,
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

    listenOnPreferredPort(server, preferredPorts)
      .then(() => {
        const address = server.address();
        if (!address || typeof address !== 'object') {
          finishWithError(new Error('Failed to bind temporary localhost OAuth callback server.'));
          return;
        }

        const port = address.port;
        activeRedirectUri = `http://localhost:${port}`;

        let authUrl;
        if (provider === 'onedrive') {
          authUrl = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
          authUrl.searchParams.set('client_id', clientId);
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
          authUrl.searchParams.set('client_id', clientId);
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
          const scope =
            driveScopeMode === 'backup'
              ? 'https://www.googleapis.com/auth/drive.file'
              : 'https://www.googleapis.com/auth/drive';
          authUrl.searchParams.set('client_id', clientId || GOOGLE_OAUTH_CLIENT_ID);
          authUrl.searchParams.set('redirect_uri', activeRedirectUri);
          authUrl.searchParams.set('response_type', 'token');
          authUrl.searchParams.set('scope', scope);
          authUrl.searchParams.set('include_granted_scopes', 'true');
          authUrl.searchParams.set('prompt', 'consent');
          if (state) authUrl.searchParams.set('state', state);
        }

        timeoutId = setTimeout(() => {
          finishWithError(new Error(`${providerLabel} sign-in timed out after 3 minutes. Please try again.`));
        }, 3 * 60 * 1000);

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
    quickNoteWindow.setAlwaysOnTop(Boolean(pinned));
  }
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

if (hasSingleInstanceLock) {
  app.on('second-instance', () => {
    showAndFocusMainWindow();
  });

  app.whenReady().then(() => {
    loadAppStateFromDisk();
    loadTraySettingsFromDisk();
    createMainWindow();
    createSystemTray();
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
  if (process.platform !== 'darwin' && (!traySettings.minimizeToTray || isQuitting || !mainWindow)) {
    app.quit();
  }
});
