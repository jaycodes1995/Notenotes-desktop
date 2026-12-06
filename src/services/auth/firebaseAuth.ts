import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  reauthenticateWithPopup,
  signInWithCredential,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import {
  Firestore,
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
  doc,
  getDocFromServer,
} from 'firebase/firestore';
import firebaseConfig from '../../../firebase-applet-config.json';
import {
  getActiveProfileId,
  readProfileLocalStorage,
  removeProfileLocalStorage,
  writeProfileLocalStorage,
} from '../profileManager';
import {
  clearPersistedOAuthToken,
  ensureFreshGoogleAccessToken,
  getDefaultGoogleClientId,
  getGoogleDesktopClientSecret,
  getPersistedOAuthRecord,
  getValidGoogleAccessToken,
  hasGoogleRefreshSession,
  hydrateGoogleSessionFromSafeStorage,
  launchDirectOAuthFlow,
  OAUTH_SESSION_CHANGED_EVENT,
  PROACTIVE_REFRESH_BUFFER_MS,
} from './directOAuth';

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

let firestoreInstance: Firestore | null = null;
let firestoreInitPromise: Promise<Firestore> | null = null;
let connectionTested = false;

/**
 * Lazily initializes Firestore with persistentLocalCache so app startup renders
 * immediately from IndexedDB/localStorage without blocking on Firebase SDK setup.
 */
export async function getFirestoreDb(): Promise<Firestore> {
  if (firestoreInstance) return firestoreInstance;
  if (firestoreInitPromise) return firestoreInitPromise;

  firestoreInitPromise = (async () => {
    try {
      firestoreInstance = initializeFirestore(
        app,
        {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        },
        firebaseConfig.firestoreDatabaseId
      );
    } catch {
      try {
        firestoreInstance = initializeFirestore(
          app,
          {
            localCache: persistentLocalCache({
              tabManager: persistentSingleTabManager({}),
            }),
          },
          firebaseConfig.firestoreDatabaseId
        );
      } catch {
        firestoreInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
      }
    }

    if (!connectionTested) {
      connectionTested = true;
      void testConnection();
    }
    return firestoreInstance;
  })();

  return firestoreInitPromise;
}

/**
 * Schedules Firestore persistentLocalCache initialization during browser idle time
 * after the local-first UI has mounted (<400ms startup budget).
 */
export function scheduleLazyFirestoreInit(): void {
  if (firestoreInstance || firestoreInitPromise) return;
  const start = () => {
    void getFirestoreDb();
  };
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback(
      start,
      { timeout: 1500 }
    );
  } else {
    setTimeout(start, 250);
  }
}

const PROFILE_GDRIVE_TOKEN_KEY = 'gdrive_token';
export const GDRIVE_FLAT_TOKEN_KEY = 'notenotes_gdrive_token';
export const GDRIVE_FLAT_TOKEN_EXP_KEY = 'notenotes_gdrive_token_exp';
export const GDRIVE_FLAT_USER_KEY = 'notenotes_gdrive_user';
const DRIVE_TOKEN_TTL_MS = 55 * 60 * 1000;
export const GDRIVE_AUTH_EVENT = 'notenotes:gdrive-auth-changed';
export const GDRIVE_EXPIRED_MESSAGE =
  'Session expired (1h) — Reconnect Google Drive';

export type DriveScopeMode = 'backup' | 'full';
export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const GOOGLE_DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export interface PersistedDriveTokenRecord {
  accessToken: string;
  expiresAt: number;
  scopeMode: DriveScopeMode;
  email?: string | null;
  expired?: boolean;
  updatedAt: number;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    const db = await getFirestoreDb();
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

const driveTokenCache = new Map<string, PersistedDriveTokenRecord>();

function notifyDriveAuthChanged(profileId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(GDRIVE_AUTH_EVENT, { detail: { profileId } }));
  } catch {
    // Ignore dispatch errors
  }
}

function readProfileDriveTokenRecord(profileId = getActiveProfileId()): PersistedDriveTokenRecord | null {
  const cached = driveTokenCache.get(profileId);
  if (cached) return cached;

  const raw = readProfileLocalStorage(profileId, PROFILE_GDRIVE_TOKEN_KEY);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<PersistedDriveTokenRecord>;
    if (parsed && typeof parsed === 'object') {
      const record: PersistedDriveTokenRecord = {
        accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken : '',
        expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
        scopeMode: parsed.scopeMode === 'full' ? 'full' : 'backup',
        email: parsed.email ?? null,
        expired: Boolean(parsed.expired),
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
      driveTokenCache.set(profileId, record);
      return record;
    }
  } catch {
    // Fallback if legacy plain string token was stored
    if (raw.trim()) {
      const fallback: PersistedDriveTokenRecord = {
        accessToken: raw.trim(),
        expiresAt: Date.now() + DRIVE_TOKEN_TTL_MS,
        scopeMode: 'backup',
        updatedAt: Date.now(),
      };
      driveTokenCache.set(profileId, fallback);
      return fallback;
    }
  }
  return null;
}

function syncFlatDriveStorageKeys(
  profileId: string,
  token: string | null,
  expiresAt?: number,
  email?: string | null
): void {
  if (typeof window === 'undefined') return;
  if (profileId !== getActiveProfileId()) return;
  try {
    if (token) {
      window.localStorage.setItem(GDRIVE_FLAT_TOKEN_KEY, token);
      window.localStorage.setItem(
        GDRIVE_FLAT_TOKEN_EXP_KEY,
        String(expiresAt && expiresAt > 0 ? expiresAt : Date.now() + DRIVE_TOKEN_TTL_MS)
      );
      if (email) {
        window.localStorage.setItem(GDRIVE_FLAT_USER_KEY, email);
      }
    } else {
      window.localStorage.removeItem(GDRIVE_FLAT_TOKEN_KEY);
      window.localStorage.removeItem(GDRIVE_FLAT_TOKEN_EXP_KEY);
      window.localStorage.removeItem(GDRIVE_FLAT_USER_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

function persistDriveToken(
  token: string | null,
  scopeMode: DriveScopeMode | null = 'backup',
  profileId = getActiveProfileId(),
  email?: string | null,
  explicitExpiresAt?: number
): void {
  if (token) {
    const prev = readProfileDriveTokenRecord(profileId);
    const resolvedExpiresAt =
      typeof explicitExpiresAt === 'number' && Number.isFinite(explicitExpiresAt) && explicitExpiresAt > 0
        ? explicitExpiresAt
        : Date.now() + DRIVE_TOKEN_TTL_MS;
    const resolvedEmail = email ?? prev?.email ?? auth.currentUser?.email ?? null;
    const record: PersistedDriveTokenRecord = {
      accessToken: token,
      expiresAt: resolvedExpiresAt,
      scopeMode: scopeMode || prev?.scopeMode || 'backup',
      email: resolvedEmail,
      expired: false,
      updatedAt: Date.now(),
    };
    driveTokenCache.set(profileId, record);
    writeProfileLocalStorage(profileId, PROFILE_GDRIVE_TOKEN_KEY, JSON.stringify(record));
    syncFlatDriveStorageKeys(profileId, token, resolvedExpiresAt, resolvedEmail);
  } else {
    driveTokenCache.delete(profileId);
    removeProfileLocalStorage(profileId, PROFILE_GDRIVE_TOKEN_KEY);
    syncFlatDriveStorageKeys(profileId, null);
  }
  notifyDriveAuthChanged(profileId);
}

// Keep firebaseAuth cache synchronized whenever directOAuth refreshes/hydrates/revokes Google tokens
if (typeof window !== 'undefined') {
  window.addEventListener(OAUTH_SESSION_CHANGED_EVENT, (ev: Event) => {
    const detail = (ev as CustomEvent<{
      provider?: string;
      profileId?: string;
      cleared?: boolean;
      invalidGrant?: boolean;
    }>).detail;
    if (!detail || detail.provider !== 'gdrive') return;
    const pid = detail.profileId || getActiveProfileId();
    if (detail.invalidGrant) {
      markGoogleDriveTokenExpired(pid);
      return;
    }
    if (detail.cleared) {
      persistDriveToken(null, null, pid);
      return;
    }
    const rec = getPersistedOAuthRecord('gdrive', pid);
    if (rec?.accessToken?.trim()) {
      persistDriveToken(
        rec.accessToken.trim(),
        rec.scopeMode || 'backup',
        pid,
        rec.accountEmail || null,
        rec.expiresAt
      );
    }
  });
}

export function markGoogleDriveTokenExpired(profileId = getActiveProfileId()): void {
  const existing = readProfileDriveTokenRecord(profileId);
  const record: PersistedDriveTokenRecord = {
    accessToken: '',
    expiresAt: 0,
    scopeMode: existing?.scopeMode || 'backup',
    email: existing?.email ?? auth.currentUser?.email ?? null,
    expired: true,
    updatedAt: Date.now(),
  };
  driveTokenCache.set(profileId, record);
  writeProfileLocalStorage(profileId, PROFILE_GDRIVE_TOKEN_KEY, JSON.stringify(record));
  syncFlatDriveStorageKeys(profileId, null);
  notifyDriveAuthChanged(profileId);
}

export function isGoogleDriveTokenExpired(profileId = getActiveProfileId()): boolean {
  const record = readProfileDriveTokenRecord(profileId);
  const directRec = getPersistedOAuthRecord('gdrive', profileId);
  // If an encrypted refresh_token exists in Electron safeStorage, session is silently refreshable
  if (hasGoogleRefreshSession(profileId) && !record?.expired) {
    return false;
  }
  if (!record) {
    if (directRec?.accessToken && directRec.expiresAt) {
      return Date.now() >= directRec.expiresAt;
    }
    return false;
  }
  if (record.expired) return true;
  if (!record.accessToken || record.expiresAt <= 0) return true;
  return Date.now() >= record.expiresAt;
}

export function getGoogleDriveTokenRecord(
  profileId = getActiveProfileId()
): PersistedDriveTokenRecord | null {
  return readProfileDriveTokenRecord(profileId);
}

export function getGoogleDriveAccountEmail(profileId = getActiveProfileId()): string | null {
  const directRec = getPersistedOAuthRecord('gdrive', profileId);
  const driveRec = readProfileDriveTokenRecord(profileId);
  return auth.currentUser?.email || driveRec?.email || directRec?.accountEmail || null;
}

export function hasGoogleDriveSession(profileId = getActiveProfileId()): boolean {
  return Boolean(
    auth.currentUser ||
      getGoogleDriveAccessToken('backup', profileId) ||
      hasGoogleRefreshSession(profileId)
  );
}

export function getGoogleDriveTokenScope(profileId = getActiveProfileId()): DriveScopeMode | null {
  const directRec = getPersistedOAuthRecord('gdrive', profileId);
  if (directRec?.hasRefreshToken && directRec.scopeMode) {
    return directRec.scopeMode;
  }
  const record = readProfileDriveTokenRecord(profileId);
  if (!record || record.expired || !record.accessToken || Date.now() >= record.expiresAt) {
    return null;
  }
  return record.scopeMode;
}

export function getGoogleDriveAccessToken(
  requiredScope: DriveScopeMode = 'backup',
  profileId = getActiveProfileId()
): string | null {
  const record = readProfileDriveTokenRecord(profileId);
  const directRec = getPersistedOAuthRecord('gdrive', profileId);

  if (record && !record.expired && record.accessToken && Date.now() < record.expiresAt) {
    if (requiredScope === 'full' && record.scopeMode === 'backup') {
      return null;
    }
    return record.accessToken;
  }

  if (
    directRec?.accessToken?.trim() &&
    (!directRec.expiresAt || Date.now() < directRec.expiresAt - 15_000)
  ) {
    if (requiredScope === 'full' && directRec.scopeMode === 'backup') {
      return null;
    }
    return directRec.accessToken.trim();
  }

  return null;
}

export function clearGoogleDriveAccessToken(profileId = getActiveProfileId()): void {
  persistDriveToken(null, null, profileId);
}

export function subscribeToDriveAuthChanges(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = () => callback();
  const onStorage = (e: StorageEvent) => {
    if (e.key && (e.key.endsWith(`_${PROFILE_GDRIVE_TOKEN_KEY}`) || e.key.includes('direct_oauth_tokens_v1'))) {
      driveTokenCache.clear();
      callback();
    }
  };
  window.addEventListener(GDRIVE_AUTH_EVENT, onCustom);
  window.addEventListener(OAUTH_SESSION_CHANGED_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(GDRIVE_AUTH_EVENT, onCustom);
    window.removeEventListener(OAUTH_SESSION_CHANGED_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}

export interface GoogleAuthSession {
  user: User;
  driveAccessToken: string | null;
}

interface ElectronBridge {
  isElectron?: boolean;
  oauthCapture?: (options: unknown) => Promise<unknown>;
  googleSignIn?: (
    input:
      | string[]
      | {
          scopes: string[];
          firebaseConfig: {
            apiKey: string;
            authDomain: string;
            projectId?: string;
            appId?: string;
          };
        }
  ) => Promise<{ idToken: string; accessToken: string | null; email?: string | null }>;
  openExternal?: (url: string) => Promise<void>;
  getAppVersion?: () => Promise<string>;
}

const getElectronBridge = (): ElectronBridge | undefined =>
  typeof window !== 'undefined'
    ? (window as Window & { electronAPI?: ElectronBridge }).electronAPI
    : undefined;

const isElectronDesktop = (): boolean => Boolean(getElectronBridge()?.isElectron);

function buildFallbackElectronUser(email: string | null | undefined, profileId: string): User {
  return {
    uid: `gdrive_${profileId}`,
    email: email || null,
    emailVerified: Boolean(email),
    isAnonymous: false,
    providerData: [],
  } as unknown as User;
}

function buildGoogleAuthProvider(
  includeDriveScopes = true,
  scopeMode: DriveScopeMode = 'backup'
): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  if (includeDriveScopes) {
    provider.addScope(GOOGLE_DRIVE_FILE_SCOPE);
    if (scopeMode === 'full') {
      provider.addScope(GOOGLE_DRIVE_SCOPE);
    }
  }
  provider.setCustomParameters({
    prompt: 'select_account',
  });
  return provider;
}

/**
 * Primary Option: Quick Sign-In with Google (Firebase Auth, Zero Setup).
 * - Web / AI Studio Preview: calls Firebase `signInWithPopup` directly.
 * - Compiled Windows `.exe`: runs Firebase `signInWithPopup` via localhost in system browser
 *   and restores session with `signInWithCredential` — zero `client_secret` required.
 */
export async function signInWithGoogleQuickFirebase(
  scopeMode: DriveScopeMode = 'backup',
  profileId = getActiveProfileId(),
  includeDriveScopes = true
): Promise<GoogleAuthSession> {
  const scopes = includeDriveScopes
    ? scopeMode === 'full'
      ? [GOOGLE_DRIVE_FILE_SCOPE, GOOGLE_DRIVE_SCOPE]
      : [GOOGLE_DRIVE_FILE_SCOPE]
    : [];

  // Switch cleanly to 1-hour Firebase mode for this profile so stale PKCE refresh state won't conflict
  clearPersistedOAuthToken('gdrive', profileId);

  if (isElectronDesktop()) {
    const bridge = getElectronBridge();
    if (!bridge?.googleSignIn) {
      throw new Error('Electron Google Sign-In bridge is unavailable.');
    }
    const { idToken, accessToken, email } = await bridge.googleSignIn({
      scopes,
      firebaseConfig: {
        apiKey: firebaseConfig.apiKey,
        authDomain: firebaseConfig.authDomain,
        projectId: firebaseConfig.projectId,
        appId: firebaseConfig.appId,
      },
    });

    let firebaseUser: User | null = auth.currentUser;
    if (idToken) {
      try {
        const credential = GoogleAuthProvider.credential(idToken, accessToken ?? undefined);
        const result = await signInWithCredential(auth, credential);
        firebaseUser = result.user;
      } catch {
        // Non-fatal if accessToken was already returned directly
      }
    }

    const resolvedEmail = firebaseUser?.email || email || null;
    if (accessToken) {
      persistDriveToken(
        accessToken,
        scopeMode,
        profileId,
        resolvedEmail,
        Date.now() + DRIVE_TOKEN_TTL_MS
      );
    }

    return {
      user: firebaseUser || buildFallbackElectronUser(resolvedEmail, profileId),
      driveAccessToken: accessToken,
    };
  }

  const provider = buildGoogleAuthProvider(includeDriveScopes, scopeMode);
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const driveAccessToken = credential?.accessToken ?? null;

  if (driveAccessToken) {
    persistDriveToken(
      driveAccessToken,
      scopeMode,
      profileId,
      result.user.email,
      Date.now() + DRIVE_TOKEN_TTL_MS
    );
  }

  return {
    user: result.user,
    driveAccessToken,
  };
}

/**
 * Secondary Option: Offline Auto-Refresh Sync (Desktop OAuth2 PKCE + Electron safeStorage).
 * Uses `http://localhost:42813/callback` PKCE loopback with `client_id` + `client_secret`
 * so `refresh_token` persists permanently across restarts and 1-hour token windows.
 */
export async function signInWithGoogleOfflineOAuth(
  scopeMode: DriveScopeMode = 'backup',
  profileId = getActiveProfileId()
): Promise<GoogleAuthSession> {
  const oauthRes = await launchDirectOAuthFlow({
    provider: 'gdrive',
    driveScopeMode: scopeMode,
    profileId,
  });

  let firebaseUser: User | null = auth.currentUser;
  if (oauthRes.idToken) {
    try {
      const credential = GoogleAuthProvider.credential(oauthRes.idToken, oauthRes.accessToken);
      const result = await signInWithCredential(auth, credential);
      firebaseUser = result.user;
    } catch {
      // Non-fatal: Drive PKCE session + safeStorage refresh token works independently
    }
  }

  const resolvedEmail = firebaseUser?.email || oauthRes.accountEmail || null;
  if (oauthRes.accessToken) {
    persistDriveToken(
      oauthRes.accessToken,
      oauthRes.scopeMode || scopeMode,
      profileId,
      resolvedEmail,
      oauthRes.expiresAt
    );
  }

  return {
    user: firebaseUser || buildFallbackElectronUser(resolvedEmail, profileId),
    driveAccessToken: oauthRes.accessToken,
  };
}

/**
 * Unified Google Sign-In entry point:
 * Uses Offline Auto-Refresh OAuth2 when Electron Desktop has a configured Desktop Client Secret,
 * otherwise uses Quick Firebase Sign-In (`signInWithGoogleQuickFirebase`) with zero secret setup.
 */
export async function signInWithGoogle(
  includeDriveScopes = true,
  scopeMode: DriveScopeMode = 'backup',
  profileId = getActiveProfileId()
): Promise<GoogleAuthSession> {
  if (isElectronDesktop() && includeDriveScopes) {
    const resolvedDesktopId = getDefaultGoogleClientId(true);
    const hasDesktopSecret = Boolean(getGoogleDesktopClientSecret(resolvedDesktopId));
    if (hasDesktopSecret) {
      return signInWithGoogleOfflineOAuth(scopeMode, profileId);
    }
  }
  return signInWithGoogleQuickFirebase(scopeMode, profileId, includeDriveScopes);
}

/**
 * Refreshes a Google Drive OAuth access token silently via Electron `safeStorage`
 * `refresh_token` when using Offline Auto-Refresh mode, or runs quick Firebase
 * popup reconnect when using the 1-hour Firebase session mode.
 */
export async function reconnectGoogleDriveSession(
  profileId = getActiveProfileId(),
  scopeMode: DriveScopeMode = 'backup'
): Promise<GoogleAuthSession> {
  if (isElectronDesktop()) {
    await hydrateGoogleSessionFromSafeStorage(profileId);
    const directRec = getPersistedOAuthRecord('gdrive', profileId);
    const scopeSatisfied = scopeMode !== 'full' || directRec?.scopeMode === 'full';
    if (scopeSatisfied && (directRec?.hasRefreshToken || directRec?.refreshToken)) {
      const refreshedToken = await ensureFreshGoogleAccessToken(profileId, directRec.clientId, true);
      if (refreshedToken) {
        const latestRec = getPersistedOAuthRecord('gdrive', profileId);
        const email = auth.currentUser?.email || latestRec?.accountEmail || null;
        persistDriveToken(
          refreshedToken,
          latestRec?.scopeMode || scopeMode,
          profileId,
          email,
          latestRec?.expiresAt
        );
        return {
          user: auth.currentUser || buildFallbackElectronUser(email, profileId),
          driveAccessToken: refreshedToken,
        };
      }
      return signInWithGoogleOfflineOAuth(scopeMode, profileId);
    }
    return signInWithGoogleQuickFirebase(scopeMode, profileId, true);
  }

  if (!auth.currentUser) {
    return signInWithGoogleQuickFirebase(scopeMode, profileId, true);
  }

  const provider = buildGoogleAuthProvider(true, scopeMode);
  try {
    const result = await reauthenticateWithPopup(auth.currentUser, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const driveAccessToken = credential?.accessToken ?? null;
    if (driveAccessToken) {
      persistDriveToken(
        driveAccessToken,
        scopeMode,
        profileId,
        result.user.email,
        Date.now() + DRIVE_TOKEN_TTL_MS
      );
    }
    return {
      user: result.user,
      driveAccessToken,
    };
  } catch (err) {
    const code = (err as { code?: string } | null)?.code || '';
    if (
      code === 'auth/user-mismatch' ||
      code === 'auth/credential-already-in-use' ||
      code === 'auth/requires-recent-login'
    ) {
      return signInWithGoogleQuickFirebase(scopeMode, profileId, true);
    }
    throw err;
  }
}

export async function fetchGoogleDriveToken(
  forceRefresh = false,
  scopeMode: DriveScopeMode = 'backup',
  profileId = getActiveProfileId()
): Promise<string> {
  // Always attempt silent refresh via safeStorage before falling back to interactive sign-in
  const validToken = await getValidGoogleAccessToken({
    profileId,
    requiredScope: scopeMode,
    forceRefresh:
      forceRefresh && isElectronDesktop() && hasGoogleRefreshSession(profileId),
  });

  if (validToken) {
    const rec = getPersistedOAuthRecord('gdrive', profileId);
    if (rec && (!forceRefresh || !rec.expiresAt || Date.now() < rec.expiresAt - PROACTIVE_REFRESH_BUFFER_MS)) {
      persistDriveToken(
        validToken,
        rec.scopeMode || scopeMode,
        profileId,
        rec.accountEmail || auth.currentUser?.email || null,
        rec.expiresAt
      );
      return validToken;
    }
    if (!forceRefresh) {
      return validToken;
    }
  }

  const session = auth.currentUser || hasGoogleRefreshSession(profileId)
    ? await reconnectGoogleDriveSession(profileId, scopeMode)
    : await signInWithGoogle(true, scopeMode, profileId);

  if (!session.driveAccessToken) {
    throw new Error(
      'Google Drive access token was not granted. Please allow Google Drive permissions during sign-in.'
    );
  }
  return session.driveAccessToken;
}

export async function signOutFirebase(profileId = getActiveProfileId()): Promise<void> {
  clearGoogleDriveAccessToken(profileId);
  clearPersistedOAuthToken('gdrive', profileId);
  await signOut(auth).catch(() => {
    // Ignore Firebase sign-out errors when running purely on PKCE Drive token
  });
}

export function subscribeToAuthState(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    callback(user);
  });
}

export function getCurrentUser(): User | null {
  return auth.currentUser;
}
