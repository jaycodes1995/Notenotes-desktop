import {
  DEFAULT_PROFILE_ID,
  getActiveProfileId,
  readProfileLocalStorage,
  writeProfileLocalStorage,
} from '../profileManager';

export type OAuthSyncProvider = 'gdrive' | 'onedrive' | 'dropbox';

export interface PersistedOAuthRecord {
  provider: OAuthSyncProvider;
  accessToken: string;
  refreshToken?: string;
  hasRefreshToken?: boolean;
  clientId?: string;
  scopeMode?: 'backup' | 'full';
  expiresAt?: number;
  accountName?: string;
  accountEmail?: string;
  updatedAt: number;
}

export interface DirectOAuthResult {
  accessToken: string;
  refreshToken?: string;
  hasRefreshToken?: boolean;
  expiresIn?: number;
  expiresAt?: number;
  idToken?: string;
  scopeMode?: 'backup' | 'full';
  accountName?: string;
  accountEmail?: string;
  clientId: string;
  redirectUri: string;
}

export interface OAuthCallbackPayload {
  type: 'NOTENOTES_OAUTH_CALLBACK';
  state?: string;
  accessToken?: string;
  code?: string;
  expiresIn?: number;
  error?: string;
  errorDescription?: string;
}

const RUNTIME_ENV = (
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env || {}
);

export const FALLBACK_GOOGLE_DESKTOP_CLIENT_ID =
  '107223030727-4daa558k7m74psqe27426k3boeer8osd.apps.googleusercontent.com';

const ENV_GOOGLE_DESKTOP_CLIENT_ID = (RUNTIME_ENV.VITE_GOOGLE_DESKTOP_CLIENT_ID || '').trim();
const ENV_GOOGLE_CLIENT_ID = (RUNTIME_ENV.VITE_GOOGLE_CLIENT_ID || '').trim();

export const GOOGLE_DESKTOP_CLIENT_ID =
  ENV_GOOGLE_DESKTOP_CLIENT_ID ||
  ENV_GOOGLE_CLIENT_ID ||
  FALLBACK_GOOGLE_DESKTOP_CLIENT_ID;
export const GOOGLE_DESKTOP_CLIENT_SECRET = (
  RUNTIME_ENV.VITE_GOOGLE_DESKTOP_CLIENT_SECRET || ''
).trim();
export const GOOGLE_WEB_CLIENT_ID =
  ENV_GOOGLE_CLIENT_ID ||
  '107223030727-tf1ealerg1d4rjimj1t88tefvltjj83c.apps.googleusercontent.com';

export const CUSTOM_GOOGLE_CLIENT_ID_STORAGE_KEY = 'notenotes_google_client_id';
export const CUSTOM_GOOGLE_CLIENT_SECRET_STORAGE_KEY = 'notenotes_google_client_secret';

export function getSavedGoogleClientIdOverride(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(CUSTOM_GOOGLE_CLIENT_ID_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setSavedGoogleClientIdOverride(value: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = (value || '').trim();
    if (clean) {
      window.localStorage.setItem(CUSTOM_GOOGLE_CLIENT_ID_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(CUSTOM_GOOGLE_CLIENT_ID_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota/access errors
  }
}

export function getSavedGoogleClientSecretOverride(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(CUSTOM_GOOGLE_CLIENT_SECRET_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setSavedGoogleClientSecretOverride(value: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = (value || '').trim();
    if (clean) {
      window.localStorage.setItem(CUSTOM_GOOGLE_CLIENT_SECRET_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(CUSTOM_GOOGLE_CLIENT_SECRET_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota/access errors
  }
}

export function hasBuiltInGoogleDesktopSecret(): boolean {
  return Boolean(GOOGLE_DESKTOP_CLIENT_SECRET);
}

export function parseGoogleInstalledClientJson(rawJson: string): {
  clientId: string;
  clientSecret: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Selected file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid Google OAuth client JSON structure.');
  }
  const obj = parsed as {
    installed?: { client_id?: unknown; client_secret?: unknown };
    web?: { client_id?: unknown; client_secret?: unknown };
    client_id?: unknown;
    client_secret?: unknown;
  };
  const section = obj.installed || obj.web || obj;
  const clientId = typeof section.client_id === 'string' ? section.client_id.trim() : '';
  const clientSecret =
    typeof section.client_secret === 'string' ? section.client_secret.trim() : '';
  if (!clientId || !clientSecret) {
    throw new Error(
      'Could not find installed.client_id and installed.client_secret in that JSON file. Choose a Desktop app client_secret_*.json downloaded from Google Cloud Console.'
    );
  }
  return { clientId, clientSecret };
}

export function isElectronOAuthRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = (window as Window & { electronAPI?: ElectronOAuthBridge }).electronAPI;
  return Boolean(bridge?.isElectron || bridge?.oauthCapture || bridge?.startGoogleOAuth);
}

export function getDefaultGoogleClientId(isElectron = isElectronOAuthRuntime()): string {
  const customOverride = getSavedGoogleClientIdOverride();
  if (isElectron) {
    if (customOverride) return customOverride;
    if (ENV_GOOGLE_DESKTOP_CLIENT_ID) return ENV_GOOGLE_DESKTOP_CLIENT_ID;
    if (ENV_GOOGLE_CLIENT_ID) return ENV_GOOGLE_CLIENT_ID;
    return FALLBACK_GOOGLE_DESKTOP_CLIENT_ID;
  }
  return customOverride || ENV_GOOGLE_CLIENT_ID || GOOGLE_WEB_CLIENT_ID;
}

export function getGoogleDesktopClientSecret(clientId?: string): string | undefined {
  const secret = getSavedGoogleClientSecretOverride() || GOOGLE_DESKTOP_CLIENT_SECRET;
  if (!secret) {
    return undefined;
  }
  const cleanId = (clientId || '').trim();
  const customOverrideId = getSavedGoogleClientIdOverride();
  if (
    cleanId &&
    cleanId === GOOGLE_WEB_CLIENT_ID &&
    cleanId !== GOOGLE_DESKTOP_CLIENT_ID &&
    cleanId !== customOverrideId
  ) {
    return undefined;
  }
  if (
    isElectronOAuthRuntime() ||
    cleanId === GOOGLE_DESKTOP_CLIENT_ID ||
    (customOverrideId && cleanId === customOverrideId) ||
    Boolean(getSavedGoogleClientSecretOverride())
  ) {
    return secret;
  }
  return undefined;
}

export const DEFAULT_GDRIVE_OAUTH_CLIENT_ID = GOOGLE_DESKTOP_CLIENT_ID;

const ENV_DROPBOX_APP_KEY = (
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_DROPBOX_APP_KEY || ''
).trim();
export const DEFAULT_DROPBOX_APP_KEY = ENV_DROPBOX_APP_KEY || '2rxfky8uqdoqubv';
export const DROPBOX_OAUTH_PORT = 42813;
export const DROPBOX_ELECTRON_REDIRECT_URI = `http://localhost:${DROPBOX_OAUTH_PORT}/callback`;
export const GOOGLE_ELECTRON_REDIRECT_URI = `http://localhost:${DROPBOX_OAUTH_PORT}/callback`;

export const PROACTIVE_REFRESH_BUFFER_MS = 10 * 60 * 1000;
export const PROACTIVE_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
export const OAUTH_SESSION_CHANGED_EVENT = 'notenotes:direct-oauth-changed';

const LEGACY_STORAGE_KEY = 'notenotes_direct_oauth_tokens_v1';
const OAUTH_STATE_PREFIX = 'notenotes_oauth_';

type OAuthTokenStore = Partial<Record<OAuthSyncProvider, PersistedOAuthRecord>>;

function dispatchOAuthSessionChanged(detail: {
  provider: OAuthSyncProvider;
  profileId: string;
  cleared?: boolean;
  refreshed?: boolean;
  invalidGrant?: boolean;
}): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(OAUTH_SESSION_CHANGED_EVENT, { detail }));
  } catch {
    // Ignore event dispatch failures
  }
}

function readStore(profileId?: string): OAuthTokenStore {
  if (typeof window === 'undefined') return {};
  try {
    const id = profileId || getActiveProfileId();
    const raw = readProfileLocalStorage(
      id,
      'direct_oauth_tokens_v1',
      id === DEFAULT_PROFILE_ID ? LEGACY_STORAGE_KEY : undefined
    );
    if (!raw) return {};
    const parsed = JSON.parse(raw) as OAuthTokenStore;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStore(store: OAuthTokenStore, profileId?: string): void {
  if (typeof window === 'undefined') return;
  const id = profileId || getActiveProfileId();
  writeProfileLocalStorage(
    id,
    'direct_oauth_tokens_v1',
    JSON.stringify(store),
    id === DEFAULT_PROFILE_ID ? LEGACY_STORAGE_KEY : undefined
  );
}

export function getPersistedOAuthRecord(
  provider: OAuthSyncProvider,
  profileId?: string
): PersistedOAuthRecord | null {
  const store = readStore(profileId);
  return store[provider] || null;
}

export function getPersistedOAuthToken(
  provider: OAuthSyncProvider,
  profileId?: string
): string | null {
  const rec = getPersistedOAuthRecord(provider, profileId);
  return rec?.accessToken?.trim() || null;
}

export function savePersistedOAuthToken(
  provider: OAuthSyncProvider,
  accessToken: string,
  options?: {
    refreshToken?: string;
    hasRefreshToken?: boolean;
    clientId?: string;
    scopeMode?: 'backup' | 'full';
    expiresIn?: number;
    expiresAt?: number;
    accountName?: string;
    accountEmail?: string;
    profileId?: string;
  }
): PersistedOAuthRecord {
  const pid = options?.profileId || getActiveProfileId();
  const store = readStore(pid);
  const prev = store[provider];
  const cleanToken = extractOAuthTokenFromInput(accessToken);
  const nextRefreshToken = options?.refreshToken ?? prev?.refreshToken;
  const computedExpiresAt =
    typeof options?.expiresAt === 'number' && Number.isFinite(options.expiresAt)
      ? options.expiresAt
      : options?.expiresIn && options.expiresIn > 0
      ? Date.now() + options.expiresIn * 1000
      : prev?.expiresAt;
  const record: PersistedOAuthRecord = {
    provider,
    accessToken: cleanToken,
    refreshToken: nextRefreshToken,
    hasRefreshToken: options?.hasRefreshToken ?? (Boolean(nextRefreshToken) || prev?.hasRefreshToken),
    clientId: options?.clientId ?? prev?.clientId,
    scopeMode: options?.scopeMode ?? prev?.scopeMode,
    expiresAt: computedExpiresAt,
    accountName: options?.accountName ?? prev?.accountName,
    accountEmail: options?.accountEmail ?? prev?.accountEmail,
    updatedAt: Date.now(),
  };
  store[provider] = record;
  writeStore(store, pid);
  dispatchOAuthSessionChanged({ provider, profileId: pid });
  return record;
}

export function clearPersistedOAuthToken(
  provider: OAuthSyncProvider,
  profileId?: string
): void {
  const pid = profileId || getActiveProfileId();
  const store = readStore(pid);
  delete store[provider];
  writeStore(store, pid);

  if (typeof window !== 'undefined') {
    const bridge = (window as Window & { electronAPI?: ElectronOAuthBridge }).electronAPI;
    if (provider === 'dropbox' && bridge?.clearDropboxRefreshToken) {
      void bridge.clearDropboxRefreshToken(pid).catch(() => {
        // Ignore Electron safeStorage cleanup failure
      });
    } else if (provider === 'gdrive' && bridge?.clearGoogleRefreshToken) {
      void bridge.clearGoogleRefreshToken(pid).catch(() => {
        // Ignore Electron safeStorage cleanup failure
      });
    }
  }
  dispatchOAuthSessionChanged({ provider, profileId: pid, cleared: true });
}

/**
 * Safely clears ONLY the user's stored Google Desktop Client Secret override
 * and their encrypted offline refresh token in Electron safeStorage.
 * Preserves the custom/fallback Client ID and active Firebase 1-click sign-in.
 */
export function clearStoredGoogleClientSecretAndRefreshToken(profileId?: string): void {
  setSavedGoogleClientSecretOverride('');
  const pid = profileId || getActiveProfileId();
  const store = readStore(pid);
  if (store.gdrive) {
    delete store.gdrive;
    writeStore(store, pid);
  }
  if (typeof window !== 'undefined') {
    const bridge = (window as Window & { electronAPI?: ElectronOAuthBridge }).electronAPI;
    if (bridge?.clearGoogleRefreshToken) {
      void bridge.clearGoogleRefreshToken(pid).catch(() => {
        // Ignore Electron safeStorage cleanup failure
      });
    }
  }
  dispatchOAuthSessionChanged({ provider: 'gdrive', profileId: pid, cleared: true });
}

/**
 * Extracts a clean OAuth access_token if the user pastes a full redirect callback URL
 * (e.g. `http://localhost:53682/#access_token=ya29...&token_type=Bearer`) or raw token string.
 */
export function extractOAuthTokenFromInput(rawInput: string): string {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return '';

  if (trimmed.includes('access_token=')) {
    const hashIdx = trimmed.indexOf('#');
    const queryIdx = trimmed.indexOf('?');
    const fragment =
      hashIdx >= 0
        ? trimmed.slice(hashIdx + 1)
        : queryIdx >= 0
        ? trimmed.slice(queryIdx + 1)
        : trimmed;
    const params = new URLSearchParams(fragment);
    const extracted = params.get('access_token');
    if (extracted) return extracted.trim();
  }

  return trimmed.replace(/^Bearer\s+/i, '').trim();
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const verifier = base64UrlEncode(randomBytes);
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

function buildProviderAuthorizeConfig(params: {
  provider: OAuthSyncProvider;
  clientId: string;
  redirectUri: string;
  state: string;
  driveScopeMode?: 'backup' | 'full';
  pkceChallenge?: string;
}): {
  authUrl: string;
  tokenUrl?: string;
  usePkce: boolean;
} {
  const { provider, clientId, redirectUri, state, driveScopeMode = 'full', pkceChallenge } = params;

  if (provider === 'gdrive') {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const scope =
      driveScopeMode === 'full'
        ? 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.file openid email profile'
        : 'https://www.googleapis.com/auth/drive.file openid email profile';
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', scope);
    url.searchParams.set('include_granted_scopes', 'true');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', state);
    if (pkceChallenge) {
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('access_type', 'offline');
      url.searchParams.set('code_challenge', pkceChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      return {
        authUrl: url.toString(),
        tokenUrl: 'https://oauth2.googleapis.com/token',
        usePkce: true,
      };
    }
    url.searchParams.set('response_type', 'token');
    return { authUrl: url.toString(), usePkce: false };
  }

  if (provider === 'onedrive') {
    const url = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', 'Files.ReadWrite.All offline_access User.Read');
    url.searchParams.set('state', state);
    if (pkceChallenge) {
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('response_mode', 'query');
      url.searchParams.set('code_challenge', pkceChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      return {
        authUrl: url.toString(),
        tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
        usePkce: true,
      };
    }
    url.searchParams.set('response_type', 'token');
    return { authUrl: url.toString(), usePkce: false };
  }

  // Dropbox
  const url = new URL('https://www.dropbox.com/oauth2/authorize');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  if (pkceChallenge) {
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('token_access_type', 'offline');
    url.searchParams.set('code_challenge', pkceChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return {
      authUrl: url.toString(),
      tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
      usePkce: true,
    };
  }
  url.searchParams.set('response_type', 'token');
  return { authUrl: url.toString(), usePkce: false };
}

async function exchangePkceCodeInBrowser(params: {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number; idToken?: string }> {
  const body = new URLSearchParams({
    client_id: params.clientId,
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });
  if (params.clientSecret) {
    body.set('client_secret', params.clientSecret);
  }

  const res = await fetch(params.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    id_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(
      data.error_description || data.error || `OAuth token exchange failed (HTTP ${res.status}).`
    );
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: data.expires_in,
    idToken: data.id_token,
  };
}

/**
 * If the current window is a web OAuth popup returning to the app origin with
 * `#access_token=...` or `?code=...&state=notenotes_oauth_...`, forwards the
 * credentials to `window.opener` and closes the popup cleanly.
 */
export function handleWebOAuthPopupReturnIfPresent(): boolean {
  if (typeof window === 'undefined' || !window.opener) return false;

  const hashParams = new URLSearchParams(
    window.location.hash ? window.location.hash.replace(/^#/, '') : ''
  );
  const queryParams = new URLSearchParams(window.location.search || '');
  const state = hashParams.get('state') || queryParams.get('state') || '';
  if (!state.startsWith(OAUTH_STATE_PREFIX)) return false;

  const payload: OAuthCallbackPayload = {
    type: 'NOTENOTES_OAUTH_CALLBACK',
    state,
    accessToken: hashParams.get('access_token') || queryParams.get('access_token') || undefined,
    code: queryParams.get('code') || hashParams.get('code') || undefined,
    expiresIn: Number(hashParams.get('expires_in') || queryParams.get('expires_in')) || undefined,
    error: hashParams.get('error') || queryParams.get('error') || undefined,
    errorDescription:
      hashParams.get('error_description') || queryParams.get('error_description') || undefined,
  };

  try {
    window.opener.postMessage(payload, window.location.origin);
  } catch {
    // Opener may already be closed
  }
  try {
    window.close();
  } catch {
    // Ignore close restriction
  }
  return true;
}

export function getExpectedWebRedirectUri(provider?: OAuthSyncProvider): string {
  if (typeof window === 'undefined') {
    return provider === 'dropbox' ? 'http://localhost:3000' : 'http://localhost:3000/';
  }
  if (provider === 'dropbox') {
    return window.location.origin;
  }
  return `${window.location.origin}${window.location.pathname}`;
}

interface ElectronOAuthBridge {
  isElectron?: boolean;
  oauthCapture?: (options: {
    provider: OAuthSyncProvider;
    clientId: string;
    clientSecret?: string;
    redirectUri?: string;
    scopes?: string[];
    state: string;
    profileId?: string;
    driveScopeMode?: 'backup' | 'full';
    codeChallenge?: string;
    codeVerifier?: string;
    preferredPorts?: number[];
  }) => Promise<{
    accessToken: string;
    refreshToken?: string;
    hasRefreshToken?: boolean;
    expiresIn?: number;
    expiresAt?: number;
    idToken?: string;
    userEmail?: string;
    accountEmail?: string;
    accountName?: string;
    clientId?: string;
    scopeMode?: 'backup' | 'full';
    redirectUri: string;
  }>;
  startGoogleOAuth?: (options: {
    clientId: string;
    clientSecret?: string;
    redirectUri?: string;
    scopes?: string[];
    state?: string;
    profileId?: string;
    driveScopeMode?: 'backup' | 'full';
    codeChallenge?: string;
    codeVerifier?: string;
    preferredPorts?: number[];
  }) => Promise<{
    accessToken: string;
    refreshToken?: string;
    hasRefreshToken?: boolean;
    expiresIn?: number;
    expiresAt?: number;
    idToken?: string;
    userEmail?: string;
    accountEmail?: string;
    accountName?: string;
    clientId?: string;
    scopeMode?: 'backup' | 'full';
    redirectUri: string;
  }>;
  refreshDropboxAccessToken?: (payload: {
    profileId?: string;
    clientId?: string;
  }) => Promise<{
    accessToken: string;
    expiresIn?: number;
    expiresAt?: number;
    clientId?: string;
  }>;
  getDropboxRefreshTokenStatus?: (profileId?: string) => Promise<{
    hasRefreshToken: boolean;
    clientId?: string;
    safeStorageAvailable?: boolean;
  }>;
  getDropboxSession?: (profileId?: string) => Promise<{
    accessToken?: string;
    expiresAt?: number;
    hasRefreshToken: boolean;
    clientId?: string;
    accountName?: string;
    accountEmail?: string;
    safeStorageAvailable?: boolean;
  }>;
  saveDropboxSession?: (payload: {
    profileId?: string;
    accessToken?: string;
    expiresAt?: number;
    refreshToken?: string;
    clientId?: string;
    accountName?: string;
    accountEmail?: string;
  }) => Promise<{ ok: boolean; encrypted?: boolean }>;
  clearDropboxRefreshToken?: (profileId?: string) => Promise<{ ok: boolean } | void>;
  refreshGoogleAccessToken?: (payload: {
    profileId?: string;
    clientId?: string;
    clientSecret?: string;
  }) => Promise<{
    accessToken: string;
    expiresIn?: number;
    expiresAt?: number;
    clientId?: string;
    scopeMode?: 'backup' | 'full';
    userEmail?: string;
    accountName?: string;
  }>;
  refreshGoogleOAuth?: (payload: {
    profileId?: string;
    clientId?: string;
    clientSecret?: string;
  }) => Promise<{
    accessToken: string;
    expiresIn?: number;
    expiresAt?: number;
    clientId?: string;
    scopeMode?: 'backup' | 'full';
    userEmail?: string;
    accountName?: string;
  }>;
  getGoogleRefreshTokenStatus?: (profileId?: string) => Promise<{
    hasRefreshToken: boolean;
    clientId?: string;
    scopeMode?: 'backup' | 'full';
    safeStorageAvailable?: boolean;
  }>;
  getGoogleSession?: (profileId?: string) => Promise<{
    accessToken?: string;
    expiresAt?: number;
    hasRefreshToken: boolean;
    clientId?: string;
    scopeMode?: 'backup' | 'full';
    userEmail?: string;
    accountName?: string;
    safeStorageAvailable?: boolean;
  }>;
  saveGoogleSession?: (payload: {
    profileId?: string;
    accessToken?: string;
    expiresAt?: number;
    refreshToken?: string;
    clientId?: string;
    scopeMode?: 'backup' | 'full';
    userEmail?: string;
    accountName?: string;
  }) => Promise<{ ok: boolean; encrypted?: boolean }>;
  clearGoogleRefreshToken?: (profileId?: string) => Promise<{ ok: boolean } | void>;
}

const inFlightDropboxRefreshByProfile = new Map<string, Promise<string | null>>();
const inFlightGoogleRefreshByProfile = new Map<string, Promise<string | null>>();

function getElectronOAuthBridge(): ElectronOAuthBridge | undefined {
  return typeof window !== 'undefined'
    ? (window as Window & { electronAPI?: ElectronOAuthBridge }).electronAPI
    : undefined;
}

function isInvalidGrantError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as { code?: string }).code;
  if (code === 'invalid_grant') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /invalid_grant/i.test(msg);
}

export function isDropboxAccessTokenExpired(
  rec: PersistedOAuthRecord | null,
  bufferMs = PROACTIVE_REFRESH_BUFFER_MS
): boolean {
  if (!rec || !rec.accessToken?.trim()) return true;
  if (typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt)) {
    return Date.now() >= rec.expiresAt - bufferMs;
  }
  return false;
}

export function isGoogleAccessTokenExpired(
  rec: PersistedOAuthRecord | null,
  bufferMs = PROACTIVE_REFRESH_BUFFER_MS
): boolean {
  if (!rec || !rec.accessToken?.trim()) return true;
  if (typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt)) {
    return Date.now() >= rec.expiresAt - bufferMs;
  }
  return false;
}

export function hasGoogleRefreshSession(profileId?: string): boolean {
  const rec = getPersistedOAuthRecord('gdrive', profileId);
  return Boolean(rec?.hasRefreshToken || rec?.refreshToken?.trim());
}

export async function hydrateDropboxSessionFromSafeStorage(
  profileId?: string
): Promise<PersistedOAuthRecord | null> {
  const pid = profileId || getActiveProfileId();
  const existing = getPersistedOAuthRecord('dropbox', pid);
  const electronBridge = getElectronOAuthBridge();
  if (!electronBridge?.getDropboxSession) {
    return existing;
  }
  try {
    const safeSession = await electronBridge.getDropboxSession(pid);
    if (!safeSession) return existing;
    const token = safeSession.accessToken?.trim() || existing?.accessToken || '';
    if (!token && !safeSession.hasRefreshToken) {
      return existing;
    }
    const merged = savePersistedOAuthToken('dropbox', token, {
      hasRefreshToken: safeSession.hasRefreshToken || existing?.hasRefreshToken,
      clientId: safeSession.clientId || existing?.clientId || DEFAULT_DROPBOX_APP_KEY,
      expiresAt: safeSession.expiresAt ?? existing?.expiresAt,
      accountName: safeSession.accountName || existing?.accountName,
      accountEmail: safeSession.accountEmail || existing?.accountEmail,
      profileId: pid,
    });
    return merged;
  } catch {
    return existing;
  }
}

export async function hydrateGoogleSessionFromSafeStorage(
  profileId?: string
): Promise<PersistedOAuthRecord | null> {
  const pid = profileId || getActiveProfileId();
  const existing = getPersistedOAuthRecord('gdrive', pid);
  const electronBridge = getElectronOAuthBridge();
  if (!electronBridge?.getGoogleSession) {
    return existing;
  }
  try {
    const safeSession = await electronBridge.getGoogleSession(pid);
    if (!safeSession) return existing;
    const token = safeSession.accessToken?.trim() || existing?.accessToken || '';
    if (!token && !safeSession.hasRefreshToken) {
      return existing;
    }
    const defaultGoogleClientId = getDefaultGoogleClientId();
    const resolvedPersistedClientId =
      safeSession.clientId ||
      (existing?.clientId &&
      !(isElectronOAuthRuntime() && existing.clientId === GOOGLE_WEB_CLIENT_ID && !safeSession.hasRefreshToken)
        ? existing.clientId
        : defaultGoogleClientId);
    const merged = savePersistedOAuthToken('gdrive', token, {
      hasRefreshToken: safeSession.hasRefreshToken || existing?.hasRefreshToken,
      clientId: resolvedPersistedClientId,
      scopeMode: safeSession.scopeMode || existing?.scopeMode || 'backup',
      expiresAt: safeSession.expiresAt ?? existing?.expiresAt,
      accountName: safeSession.accountName || existing?.accountName,
      accountEmail: safeSession.userEmail || existing?.accountEmail,
      profileId: pid,
    });
    return merged;
  } catch {
    return existing;
  }
}

export async function fetchDropboxAccountProfile(
  accessToken: string
): Promise<{ accountName?: string; accountEmail?: string }> {
  if (!accessToken.trim()) return {};
  try {
    const res = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken.trim()}` },
    });
    if (!res.ok) return {};
    const data = (await res.json()) as {
      email?: string;
      name?: { display_name?: string };
    };
    return {
      accountName: data.name?.display_name?.trim() || undefined,
      accountEmail: data.email?.trim() || undefined,
    };
  } catch {
    return {};
  }
}

export async function ensureFreshDropboxAccessToken(
  profileId?: string,
  clientId?: string,
  forceRefresh = false
): Promise<string | null> {
  const pid = profileId || getActiveProfileId();
  let rec = getPersistedOAuthRecord('dropbox', pid);
  if (!rec || (!rec.accessToken?.trim() && !rec.refreshToken && !rec.hasRefreshToken)) {
    rec = await hydrateDropboxSessionFromSafeStorage(pid);
  }
  const needsRefresh =
    forceRefresh || isDropboxAccessTokenExpired(rec, PROACTIVE_REFRESH_BUFFER_MS);

  if (!needsRefresh && rec?.accessToken?.trim()) {
    return rec.accessToken.trim();
  }

  const inflightKey = `${pid}::${forceRefresh ? 'force' : 'auto'}`;
  const existingPromise = inFlightDropboxRefreshByProfile.get(inflightKey);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<string | null> => {
    const resolvedClientId =
      clientId?.trim() || rec?.clientId?.trim() || DEFAULT_DROPBOX_APP_KEY;
    const electronBridge = getElectronOAuthBridge();

    if (electronBridge?.refreshDropboxAccessToken) {
      let shouldAttemptElectronRefresh =
        Boolean(rec?.hasRefreshToken || rec?.refreshToken) || forceRefresh || !rec?.accessToken;

      if (!shouldAttemptElectronRefresh && electronBridge.getDropboxRefreshTokenStatus) {
        try {
          const status = await electronBridge.getDropboxRefreshTokenStatus(pid);
          shouldAttemptElectronRefresh = Boolean(status?.hasRefreshToken);
        } catch {
          // Ignore status probe error
        }
      }

      if (shouldAttemptElectronRefresh) {
        try {
          const refreshed = await electronBridge.refreshDropboxAccessToken({
            profileId: pid,
            clientId: resolvedClientId,
          });
          if (refreshed?.accessToken) {
            savePersistedOAuthToken('dropbox', refreshed.accessToken, {
              hasRefreshToken: true,
              clientId: refreshed.clientId || resolvedClientId,
              expiresIn: refreshed.expiresIn,
              expiresAt: refreshed.expiresAt,
              profileId: pid,
            });
            dispatchOAuthSessionChanged({
              provider: 'dropbox',
              profileId: pid,
              refreshed: true,
            });
            return refreshed.accessToken;
          }
        } catch (err) {
          if (isInvalidGrantError(err)) {
            const store = readStore(pid);
            delete store.dropbox;
            writeStore(store, pid);
            dispatchOAuthSessionChanged({
              provider: 'dropbox',
              profileId: pid,
              invalidGrant: true,
            });
            throw err;
          }
          // If the token is only inside the 10-minute proactive buffer and not literally expired yet, keep using it
          const strictlyExpired = isDropboxAccessTokenExpired(rec, 15_000);
          if (!forceRefresh && !strictlyExpired && rec?.accessToken?.trim()) {
            return rec.accessToken.trim();
          }
          if (forceRefresh || strictlyExpired) {
            throw err;
          }
        }
      }
    }

    if (rec?.refreshToken?.trim()) {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: rec.refreshToken.trim(),
        client_id: resolvedClientId,
      });
      const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = (await res.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
      };
      if (!res.ok || !data.access_token) {
        if (data.error === 'invalid_grant') {
          clearPersistedOAuthToken('dropbox', pid);
        }
        throw new Error(
          data.error_description ||
            data.error ||
            `Dropbox token refresh failed (HTTP ${res.status}).`
        );
      }
      savePersistedOAuthToken('dropbox', data.access_token, {
        refreshToken: data.refresh_token?.trim() || rec.refreshToken.trim(),
        hasRefreshToken: true,
        clientId: resolvedClientId,
        expiresIn: data.expires_in,
        profileId: pid,
      });
      dispatchOAuthSessionChanged({
        provider: 'dropbox',
        profileId: pid,
        refreshed: true,
      });
      return data.access_token;
    }

    return forceRefresh ? null : rec?.accessToken?.trim() || null;
  })();

  inFlightDropboxRefreshByProfile.set(inflightKey, task);
  try {
    return await task;
  } finally {
    inFlightDropboxRefreshByProfile.delete(inflightKey);
  }
}

export async function ensureFreshGoogleAccessToken(
  profileId?: string,
  clientId?: string,
  forceRefresh = false,
  clientSecret?: string
): Promise<string | null> {
  const pid = profileId || getActiveProfileId();
  let rec = getPersistedOAuthRecord('gdrive', pid);
  if (!rec || (!rec.accessToken?.trim() && !rec.refreshToken && !rec.hasRefreshToken)) {
    rec = await hydrateGoogleSessionFromSafeStorage(pid);
  }

  const needsRefresh =
    forceRefresh || isGoogleAccessTokenExpired(rec, PROACTIVE_REFRESH_BUFFER_MS);

  if (!needsRefresh && rec?.accessToken?.trim()) {
    return rec.accessToken.trim();
  }

  const inflightKey = `${pid}::${forceRefresh ? 'force' : 'auto'}`;
  const existingPromise = inFlightGoogleRefreshByProfile.get(inflightKey);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<string | null> => {
    const defaultGoogleClientId = getDefaultGoogleClientId();
    const storedClientId = rec?.clientId?.trim();
    const customOverrideId = getSavedGoogleClientIdOverride();
    const canKeepStoredClientId =
      Boolean(storedClientId) &&
      !(
        isElectronOAuthRuntime() &&
        storedClientId === GOOGLE_WEB_CLIENT_ID &&
        !rec?.hasRefreshToken &&
        !rec?.refreshToken
      );
    const resolvedClientId =
      clientId?.trim() ||
      customOverrideId ||
      (canKeepStoredClientId ? storedClientId! : defaultGoogleClientId);
    const resolvedClientSecret =
      clientSecret?.trim() || getGoogleDesktopClientSecret(resolvedClientId);
    const electronBridge = getElectronOAuthBridge();
    const electronRefreshFn =
      electronBridge?.refreshGoogleAccessToken || electronBridge?.refreshGoogleOAuth;

    if (electronRefreshFn) {
      let shouldAttemptElectronRefresh =
        Boolean(rec?.hasRefreshToken || rec?.refreshToken) || forceRefresh || !rec?.accessToken;

      if (!shouldAttemptElectronRefresh && electronBridge?.getGoogleRefreshTokenStatus) {
        try {
          const status = await electronBridge.getGoogleRefreshTokenStatus(pid);
          shouldAttemptElectronRefresh = Boolean(status?.hasRefreshToken);
        } catch {
          // Ignore status probe error
        }
      }

      if (shouldAttemptElectronRefresh) {
        try {
          const refreshed = await electronRefreshFn({
            profileId: pid,
            clientId: resolvedClientId,
            clientSecret: resolvedClientSecret,
          });
          if (refreshed?.accessToken) {
            savePersistedOAuthToken('gdrive', refreshed.accessToken, {
              hasRefreshToken: true,
              clientId: refreshed.clientId || resolvedClientId,
              scopeMode: refreshed.scopeMode || rec?.scopeMode || 'backup',
              expiresIn: refreshed.expiresIn,
              expiresAt: refreshed.expiresAt,
              accountEmail: refreshed.userEmail || rec?.accountEmail,
              accountName: refreshed.accountName || rec?.accountName,
              profileId: pid,
            });
            dispatchOAuthSessionChanged({
              provider: 'gdrive',
              profileId: pid,
              refreshed: true,
            });
            return refreshed.accessToken;
          }
        } catch (err) {
          if (isInvalidGrantError(err)) {
            const store = readStore(pid);
            delete store.gdrive;
            writeStore(store, pid);
            dispatchOAuthSessionChanged({
              provider: 'gdrive',
              profileId: pid,
              invalidGrant: true,
            });
            return null;
          }
          // Transient error: keep refresh_token intact! If token isn't strictly expired yet, keep using it.
          const strictlyExpired = isGoogleAccessTokenExpired(rec, 15_000);
          if (!forceRefresh && !strictlyExpired && rec?.accessToken?.trim()) {
            return rec.accessToken.trim();
          }
          return null;
        }
      }
    }

    if (rec?.refreshToken?.trim()) {
      try {
        const body = new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: rec.refreshToken.trim(),
          client_id: resolvedClientId,
        });
        if (resolvedClientSecret) {
          body.set('client_secret', resolvedClientSecret);
        }
        const res = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
        const data = (await res.json().catch(() => ({}))) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          error?: string;
        };
        if (!res.ok || !data.access_token) {
          if (data.error === 'invalid_grant') {
            clearPersistedOAuthToken('gdrive', pid);
            dispatchOAuthSessionChanged({
              provider: 'gdrive',
              profileId: pid,
              invalidGrant: true,
            });
            return null;
          }
          const strictlyExpired = isGoogleAccessTokenExpired(rec, 15_000);
          return !forceRefresh && !strictlyExpired ? rec.accessToken?.trim() || null : null;
        }
        savePersistedOAuthToken('gdrive', data.access_token, {
          refreshToken: data.refresh_token?.trim() || rec.refreshToken.trim(),
          hasRefreshToken: true,
          clientId: resolvedClientId,
          scopeMode: rec.scopeMode || 'backup',
          expiresIn: data.expires_in,
          profileId: pid,
        });
        dispatchOAuthSessionChanged({
          provider: 'gdrive',
          profileId: pid,
          refreshed: true,
        });
        return data.access_token;
      } catch {
        const strictlyExpired = isGoogleAccessTokenExpired(rec, 15_000);
        return !forceRefresh && !strictlyExpired ? rec.accessToken?.trim() || null : null;
      }
    }

    if (!forceRefresh && !isGoogleAccessTokenExpired(rec, 15_000)) {
      return rec?.accessToken?.trim() || null;
    }
    return null;
  })();

  inFlightGoogleRefreshByProfile.set(inflightKey, task);
  try {
    return await task;
  } finally {
    inFlightGoogleRefreshByProfile.delete(inflightKey);
  }
}

export async function getValidGoogleAccessToken(options?: {
  profileId?: string;
  requiredScope?: 'backup' | 'full';
  forceRefresh?: boolean;
  fallbackToken?: string;
  clientId?: string;
  clientSecret?: string;
}): Promise<string | null> {
  const pid = options?.profileId || getActiveProfileId();
  let rec = getPersistedOAuthRecord('gdrive', pid);
  if (!rec || (!rec.accessToken?.trim() && !rec.refreshToken && !rec.hasRefreshToken)) {
    rec = await hydrateGoogleSessionFromSafeStorage(pid);
  }

  if (options?.requiredScope === 'full' && rec && rec.scopeMode === 'backup') {
    return null;
  }

  const storedClientId = rec?.clientId?.trim();
  const hasUsableStoredClientId =
    Boolean(storedClientId) &&
    !(
      isElectronOAuthRuntime() &&
      storedClientId === GOOGLE_WEB_CLIENT_ID &&
      !rec?.hasRefreshToken &&
      !rec?.refreshToken
    );
  const resolvedClientId =
    options?.clientId?.trim() ||
    (hasUsableStoredClientId ? storedClientId : undefined) ||
    getDefaultGoogleClientId();
  const resolvedClientSecret =
    options?.clientSecret?.trim() || getGoogleDesktopClientSecret(resolvedClientId);

  const fresh = await ensureFreshGoogleAccessToken(
    pid,
    resolvedClientId,
    Boolean(options?.forceRefresh),
    resolvedClientSecret
  );
  if (fresh?.trim()) {
    return fresh.trim();
  }

  if (!options?.forceRefresh && options?.fallbackToken?.trim()) {
    return options.fallbackToken.trim();
  }
  return null;
}

export async function getValidDropboxAccessToken(options?: {
  profileId?: string;
  clientId?: string;
  forceRefresh?: boolean;
  fallbackToken?: string;
}): Promise<string | null> {
  const pid = options?.profileId || getActiveProfileId();
  const fresh = await ensureFreshDropboxAccessToken(
    pid,
    options?.clientId,
    Boolean(options?.forceRefresh)
  );
  if (fresh?.trim()) {
    return fresh.trim();
  }
  if (!options?.forceRefresh && options?.fallbackToken?.trim()) {
    return options.fallbackToken.trim();
  }
  return null;
}

let proactiveRefreshTimerId: number | null = null;
let proactiveVisibilityHandler: (() => void) | null = null;
let proactiveOnlineHandler: (() => void) | null = null;
let proactiveCycleInFlight: Promise<void> | null = null;

export async function runProactiveTokenRefreshCycle(profileId?: string): Promise<void> {
  if (proactiveCycleInFlight) {
    return proactiveCycleInFlight;
  }
  const pid = profileId || getActiveProfileId();
  proactiveCycleInFlight = (async () => {
    try {
      let gRec = getPersistedOAuthRecord('gdrive', pid);
      if (!gRec || (!gRec.accessToken?.trim() && !gRec.hasRefreshToken)) {
        gRec = await hydrateGoogleSessionFromSafeStorage(pid);
      }
      if (
        gRec &&
        (gRec.hasRefreshToken || gRec.refreshToken) &&
        isGoogleAccessTokenExpired(gRec, PROACTIVE_REFRESH_BUFFER_MS)
      ) {
        await ensureFreshGoogleAccessToken(pid, gRec.clientId, false).catch(() => null);
      }

      let dRec = getPersistedOAuthRecord('dropbox', pid);
      if (!dRec || (!dRec.accessToken?.trim() && !dRec.hasRefreshToken)) {
        dRec = await hydrateDropboxSessionFromSafeStorage(pid);
      }
      if (
        dRec &&
        (dRec.hasRefreshToken || dRec.refreshToken) &&
        isDropboxAccessTokenExpired(dRec, PROACTIVE_REFRESH_BUFFER_MS)
      ) {
        await ensureFreshDropboxAccessToken(pid, dRec.clientId, false).catch(() => null);
      }
    } finally {
      proactiveCycleInFlight = null;
    }
  })();

  return proactiveCycleInFlight;
}

export function startProactiveTokenRefreshLoop(): () => void {
  if (typeof window === 'undefined') return () => {};

  if (proactiveRefreshTimerId === null) {
    void runProactiveTokenRefreshCycle();
    proactiveRefreshTimerId = window.setInterval(() => {
      void runProactiveTokenRefreshCycle();
    }, PROACTIVE_REFRESH_INTERVAL_MS);
  }

  if (!proactiveVisibilityHandler) {
    proactiveVisibilityHandler = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void runProactiveTokenRefreshCycle();
      }
    };
    document.addEventListener('visibilitychange', proactiveVisibilityHandler);
  }

  if (!proactiveOnlineHandler) {
    proactiveOnlineHandler = () => {
      void runProactiveTokenRefreshCycle();
    };
    window.addEventListener('online', proactiveOnlineHandler);
  }

  return stopProactiveTokenRefreshLoop;
}

export function stopProactiveTokenRefreshLoop(): void {
  if (typeof window === 'undefined') return;
  if (proactiveRefreshTimerId !== null) {
    window.clearInterval(proactiveRefreshTimerId);
    proactiveRefreshTimerId = null;
  }
  if (proactiveVisibilityHandler) {
    document.removeEventListener('visibilitychange', proactiveVisibilityHandler);
    proactiveVisibilityHandler = null;
  }
  if (proactiveOnlineHandler) {
    window.removeEventListener('online', proactiveOnlineHandler);
    proactiveOnlineHandler = null;
  }
}

export async function launchDirectOAuthFlow(options: {
  provider: OAuthSyncProvider;
  clientId?: string;
  driveScopeMode?: 'backup' | 'full';
  profileId?: string;
}): Promise<DirectOAuthResult> {
  const { provider, driveScopeMode = 'full' } = options;
  const resolvedProfileId = options.profileId || getActiveProfileId();
  const electronBridge = getElectronOAuthBridge();
  const isElectron = Boolean(electronBridge?.oauthCapture);
  const resolvedClientId =
    options.clientId?.trim() ||
    (provider === 'gdrive'
      ? getDefaultGoogleClientId(isElectron)
      : provider === 'dropbox'
      ? DEFAULT_DROPBOX_APP_KEY
      : '');

  if (!resolvedClientId) {
    const providerLabel = provider === 'onedrive' ? 'OneDrive' : 'Dropbox';
    throw new Error(
      `Enter your ${providerLabel} App Client ID first, or paste an existing access token below.`
    );
  }

  const state = `${OAUTH_STATE_PREFIX}${provider}_${Math.random().toString(36).slice(2, 10)}`;
  const usePkce = provider !== 'gdrive' || isElectron;
  const pkce = usePkce ? await createPkcePair() : null;

  // 1. Desktop Electron flow via temporary localhost callback listener on port 42813
  const electronCaptureFn =
    electronBridge?.oauthCapture ||
    (provider === 'gdrive' ? electronBridge?.startGoogleOAuth : undefined);
  if (electronCaptureFn) {
    const preferredPorts =
      provider === 'dropbox' || provider === 'gdrive' ? [DROPBOX_OAUTH_PORT] : [0];
    const googleScopes =
      driveScopeMode === 'full'
        ? [
            'https://www.googleapis.com/auth/drive',
            'https://www.googleapis.com/auth/drive.file',
            'openid',
            'email',
            'profile',
          ]
        : ['https://www.googleapis.com/auth/drive.file', 'openid', 'email', 'profile'];
    const electronResult = await electronCaptureFn({
      provider,
      clientId: resolvedClientId,
      clientSecret:
        provider === 'gdrive' ? getGoogleDesktopClientSecret(resolvedClientId) : undefined,
      redirectUri: provider === 'gdrive' ? GOOGLE_ELECTRON_REDIRECT_URI : undefined,
      scopes: provider === 'gdrive' ? googleScopes : undefined,
      state,
      profileId: resolvedProfileId,
      driveScopeMode,
      codeChallenge: pkce?.challenge,
      codeVerifier: pkce?.verifier,
      preferredPorts,
    });

    if (!electronResult.accessToken) {
      throw new Error(`No access token was returned by ${provider}.`);
    }

    const hasRefresh = Boolean(electronResult.hasRefreshToken || electronResult.refreshToken);
    const resolvedEmail = electronResult.userEmail || electronResult.accountEmail;
    const savedRecord = savePersistedOAuthToken(provider, electronResult.accessToken, {
      refreshToken: electronResult.refreshToken,
      hasRefreshToken: hasRefresh,
      clientId: resolvedClientId,
      scopeMode: provider === 'gdrive' ? electronResult.scopeMode || driveScopeMode : undefined,
      expiresIn: electronResult.expiresIn,
      expiresAt: electronResult.expiresAt,
      accountName: electronResult.accountName,
      accountEmail: resolvedEmail,
      profileId: resolvedProfileId,
    });

    return {
      accessToken: electronResult.accessToken,
      refreshToken: electronResult.refreshToken,
      hasRefreshToken: hasRefresh,
      expiresIn: electronResult.expiresIn,
      expiresAt: savedRecord.expiresAt,
      idToken: electronResult.idToken,
      scopeMode: savedRecord.scopeMode,
      accountName: savedRecord.accountName,
      accountEmail: savedRecord.accountEmail,
      clientId: resolvedClientId,
      redirectUri: electronResult.redirectUri,
    };
  }

  // 2. Web Browser popup flow
  const redirectUri = getExpectedWebRedirectUri(provider);
  const { authUrl, tokenUrl } = buildProviderAuthorizeConfig({
    provider,
    clientId: resolvedClientId,
    redirectUri,
    state,
    driveScopeMode,
    pkceChallenge: pkce?.challenge,
  });

  const width = 560;
  const height = 680;
  const left = Math.max(0, Math.round((window.screen.width - width) / 2));
  const top = Math.max(0, Math.round((window.screen.height - height) / 2));
  const popup = window.open(
    authUrl,
    `notenotes_oauth_${provider}`,
    `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`
  );

  if (!popup) {
    throw new Error(
      'Popup window was blocked by the browser. Please allow popups for this site or paste your OAuth token manually.'
    );
  }

  const callbackPayload = await new Promise<OAuthCallbackPayload>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
    };

    const finishSuccess = (payload: OAuthCallbackPayload) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        popup.close();
      } catch {
        // Ignore
      }
      resolve(payload);
    };

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        popup.close();
      } catch {
        // Ignore
      }
      reject(err);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as OAuthCallbackPayload | null;
      if (!data || data.type !== 'NOTENOTES_OAUTH_CALLBACK' || data.state !== state) return;
      if (data.error) {
        finishError(new Error(data.errorDescription || data.error));
        return;
      }
      finishSuccess(data);
    };

    window.addEventListener('message', onMessage);

    const pollTimer = window.setInterval(() => {
      if (popup.closed) {
        finishError(new Error('OAuth sign-in window was closed before completing authorization.'));
        return;
      }
      try {
        // Accessible only once popup redirects back to same origin
        if (popup.location.origin === window.location.origin) {
          const hashParams = new URLSearchParams(
            popup.location.hash ? popup.location.hash.replace(/^#/, '') : ''
          );
          const queryParams = new URLSearchParams(popup.location.search || '');
          const accessToken = hashParams.get('access_token') || queryParams.get('access_token') || undefined;
          const code = queryParams.get('code') || hashParams.get('code') || undefined;
          const error = hashParams.get('error') || queryParams.get('error') || undefined;
          const errorDescription =
            hashParams.get('error_description') || queryParams.get('error_description') || undefined;
          const expiresIn =
            Number(hashParams.get('expires_in') || queryParams.get('expires_in')) || undefined;

          if (error) {
            finishError(new Error(errorDescription || error));
          } else if (accessToken || code) {
            finishSuccess({
              type: 'NOTENOTES_OAUTH_CALLBACK',
              state,
              accessToken,
              code,
              expiresIn,
            });
          }
        }
      } catch {
        // Expected Cross-Origin while user is on Google / Microsoft / Dropbox login page
      }
    }, 300);

    const timeoutTimer = window.setTimeout(() => {
      finishError(new Error('OAuth sign-in timed out after 3 minutes. Please try again.'));
    }, 3 * 60 * 1000);
  });

  let finalAccessToken = callbackPayload.accessToken || '';
  let finalRefreshToken: string | undefined;
  let finalExpiresIn = callbackPayload.expiresIn;
  let finalIdToken: string | undefined;

  if (!finalAccessToken && callbackPayload.code && tokenUrl && pkce) {
    const exchanged = await exchangePkceCodeInBrowser({
      tokenUrl,
      clientId: resolvedClientId,
      clientSecret:
        provider === 'gdrive' ? getGoogleDesktopClientSecret(resolvedClientId) : undefined,
      code: callbackPayload.code,
      redirectUri,
      codeVerifier: pkce.verifier,
    });
    finalAccessToken = exchanged.accessToken;
    finalRefreshToken = exchanged.refreshToken;
    finalExpiresIn = exchanged.expiresIn;
    finalIdToken = exchanged.idToken;
  }

  if (!finalAccessToken) {
    throw new Error('Authorization completed, but no access token was received.');
  }

  const savedRecord = savePersistedOAuthToken(provider, finalAccessToken, {
    refreshToken: finalRefreshToken,
    hasRefreshToken: Boolean(finalRefreshToken),
    clientId: resolvedClientId,
    scopeMode: provider === 'gdrive' ? driveScopeMode : undefined,
    expiresIn: finalExpiresIn,
    profileId: resolvedProfileId,
  });

  return {
    accessToken: finalAccessToken,
    refreshToken: finalRefreshToken,
    hasRefreshToken: Boolean(finalRefreshToken),
    expiresIn: finalExpiresIn,
    expiresAt: savedRecord.expiresAt,
    idToken: finalIdToken,
    scopeMode: savedRecord.scopeMode,
    clientId: resolvedClientId,
    redirectUri,
  };
}

/**
 * One-click browser OAuth2 PKCE flow for Dropbox.
 * Uses `http://localhost:42813/callback` in Electron (with safeStorage token persistence)
 * and `window.location.origin` in web preview.
 */
export async function signInWithDropbox(options?: {
  clientId?: string;
  profileId?: string;
}): Promise<DirectOAuthResult> {
  const resolvedProfileId = options?.profileId || getActiveProfileId();
  const res = await launchDirectOAuthFlow({
    provider: 'dropbox',
    clientId: options?.clientId?.trim() || DEFAULT_DROPBOX_APP_KEY,
    profileId: resolvedProfileId,
  });

  const account = await fetchDropboxAccountProfile(res.accessToken);
  if (account.accountName || account.accountEmail) {
    savePersistedOAuthToken('dropbox', res.accessToken, {
      hasRefreshToken: res.hasRefreshToken,
      clientId: res.clientId,
      expiresAt: res.expiresAt,
      accountName: account.accountName,
      accountEmail: account.accountEmail,
      profileId: resolvedProfileId,
    });
    const electronBridge = getElectronOAuthBridge();
    if (electronBridge?.saveDropboxSession) {
      void electronBridge
        .saveDropboxSession({
          profileId: resolvedProfileId,
          accessToken: res.accessToken,
          expiresAt: res.expiresAt,
          clientId: res.clientId,
          accountName: account.accountName,
          accountEmail: account.accountEmail,
        })
        .catch(() => {
          // Ignore non-fatal metadata persist errors
        });
    }
  }

  return {
    ...res,
    accountName: account.accountName,
    accountEmail: account.accountEmail,
  };
}
