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
const DRIVE_TOKEN_TTL_MS = 55 * 60 * 1000;
export const GDRIVE_AUTH_EVENT = 'notenotes:gdrive-auth-changed';
export const GDRIVE_EXPIRED_MESSAGE =
  'Google Drive session expired after 1 hour — click Reconnect Google Drive to resume sync';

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

function persistDriveToken(
  token: string | null,
  scopeMode: DriveScopeMode | null = 'backup',
  profileId = getActiveProfileId(),
  email?: string | null
): void {
  if (token) {
    const record: PersistedDriveTokenRecord = {
      accessToken: token,
      expiresAt: Date.now() + DRIVE_TOKEN_TTL_MS,
      scopeMode: scopeMode || 'backup',
      email: email ?? auth.currentUser?.email ?? null,
      expired: false,
      updatedAt: Date.now(),
    };
    driveTokenCache.set(profileId, record);
    writeProfileLocalStorage(profileId, PROFILE_GDRIVE_TOKEN_KEY, JSON.stringify(record));
  } else {
    driveTokenCache.delete(profileId);
    removeProfileLocalStorage(profileId, PROFILE_GDRIVE_TOKEN_KEY);
  }
  notifyDriveAuthChanged(profileId);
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
  notifyDriveAuthChanged(profileId);
}

export function isGoogleDriveTokenExpired(profileId = getActiveProfileId()): boolean {
  const record = readProfileDriveTokenRecord(profileId);
  if (!record) return false;
  if (record.expired) return true;
  if (!record.accessToken || record.expiresAt <= 0) return true;
  return Date.now() >= record.expiresAt;
}

export function getGoogleDriveTokenRecord(
  profileId = getActiveProfileId()
): PersistedDriveTokenRecord | null {
  return readProfileDriveTokenRecord(profileId);
}

export function getGoogleDriveTokenScope(profileId = getActiveProfileId()): DriveScopeMode | null {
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
  if (!record || record.expired || !record.accessToken || Date.now() >= record.expiresAt) {
    return null;
  }
  if (requiredScope === 'full' && record.scopeMode === 'backup') {
    return null;
  }
  return record.accessToken;
}

export function clearGoogleDriveAccessToken(profileId = getActiveProfileId()): void {
  persistDriveToken(null, null, profileId);
}

export function subscribeToDriveAuthChanges(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = () => callback();
  const onStorage = (e: StorageEvent) => {
    if (e.key && e.key.endsWith(`_${PROFILE_GDRIVE_TOKEN_KEY}`)) {
      driveTokenCache.clear();
      callback();
    }
  };
  window.addEventListener(GDRIVE_AUTH_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(GDRIVE_AUTH_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}

export interface GoogleAuthSession {
  user: User;
  driveAccessToken: string | null;
}

interface ElectronBridge {
  isElectron?: boolean;
  googleSignIn?: (scopes: string[]) => Promise<{ idToken: string; accessToken: string | null }>;
  openExternal?: (url: string) => Promise<void>;
  getAppVersion?: () => Promise<string>;
}

const getElectronBridge = (): ElectronBridge | undefined =>
  typeof window !== 'undefined'
    ? (window as Window & { electronAPI?: ElectronBridge }).electronAPI
    : undefined;

const isElectronDesktop = (): boolean => Boolean(getElectronBridge()?.isElectron);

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
 * Unified Firebase Google Sign-In for NoteNotes Desktop & Web.
 * Always requests 'https://www.googleapis.com/auth/drive.file' (and full 'drive' when browsing/importing),
 * extracts GoogleAuthProvider.credentialFromResult(result)?.accessToken, and persists per-profile
 * in localStorage (`nn_<profileId>_gdrive_token`) with a 55-minute expiry timestamp.
 */
export async function signInWithGoogle(
  includeDriveScopes = true,
  scopeMode: DriveScopeMode = 'backup',
  profileId = getActiveProfileId()
): Promise<GoogleAuthSession> {
  const scopes = includeDriveScopes
    ? scopeMode === 'full'
      ? [GOOGLE_DRIVE_FILE_SCOPE, GOOGLE_DRIVE_SCOPE]
      : [GOOGLE_DRIVE_FILE_SCOPE]
    : [];

  if (isElectronDesktop()) {
    const bridge = getElectronBridge();
    if (!bridge?.googleSignIn) {
      throw new Error('Electron Google Sign-In bridge is unavailable.');
    }
    const { idToken, accessToken } = await bridge.googleSignIn(scopes);
    const credential = GoogleAuthProvider.credential(idToken, accessToken ?? undefined);
    const result = await signInWithCredential(auth, credential);

    if (accessToken) {
      persistDriveToken(accessToken, scopeMode, profileId, result.user.email);
    }

    return {
      user: result.user,
      driveAccessToken: accessToken,
    };
  }

  const provider = buildGoogleAuthProvider(includeDriveScopes, scopeMode);
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const driveAccessToken = credential?.accessToken ?? null;

  if (driveAccessToken) {
    persistDriveToken(driveAccessToken, scopeMode, profileId, result.user.email);
  }

  return {
    user: result.user,
    driveAccessToken,
  };
}

/**
 * Refreshes an expired 1-hour Google Drive OAuth access token via Firebase
 * `reauthenticateWithPopup` without disturbing the user's local notes.
 */
export async function reconnectGoogleDriveSession(
  profileId = getActiveProfileId(),
  scopeMode: DriveScopeMode = 'backup'
): Promise<GoogleAuthSession> {
  if (isElectronDesktop() || !auth.currentUser) {
    return signInWithGoogle(true, scopeMode, profileId);
  }

  const provider = buildGoogleAuthProvider(true, scopeMode);
  try {
    const result = await reauthenticateWithPopup(auth.currentUser, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const driveAccessToken = credential?.accessToken ?? null;
    if (driveAccessToken) {
      persistDriveToken(driveAccessToken, scopeMode, profileId, result.user.email);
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
      return signInWithGoogle(true, scopeMode, profileId);
    }
    throw err;
  }
}

export async function fetchGoogleDriveToken(
  forceRefresh = false,
  scopeMode: DriveScopeMode = 'backup',
  profileId = getActiveProfileId()
): Promise<string> {
  if (!forceRefresh) {
    const existing = getGoogleDriveAccessToken(scopeMode, profileId);
    if (existing) return existing;
  }

  const session = auth.currentUser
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
  await signOut(auth);
}

export function subscribeToAuthState(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    callback(user);
  });
}

export function getCurrentUser(): User | null {
  return auth.currentUser;
}
