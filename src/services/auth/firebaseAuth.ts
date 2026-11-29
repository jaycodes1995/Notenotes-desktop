import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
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

const DRIVE_TOKEN_STORAGE_KEY = 'notenotes_gdrive_oauth_token';
const DRIVE_TOKEN_EXPIRY_KEY = 'notenotes_gdrive_oauth_expiry';
const DRIVE_TOKEN_SCOPE_KEY = 'notenotes_gdrive_oauth_scope';
export type DriveScopeMode = 'backup' | 'full';
export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const GOOGLE_DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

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

let cachedDriveToken: string | null = null;
let cachedDriveTokenExpiry = 0;
let cachedDriveScopeMode: DriveScopeMode | null = null;

function persistDriveToken(token: string | null, scopeMode: DriveScopeMode | null = null): void {
  cachedDriveToken = token;
  cachedDriveScopeMode = token ? scopeMode : null;
  if (token) {
    cachedDriveTokenExpiry = Date.now() + 55 * 60 * 1000;
    try {
      sessionStorage.setItem(DRIVE_TOKEN_STORAGE_KEY, token);
      sessionStorage.setItem(DRIVE_TOKEN_EXPIRY_KEY, String(cachedDriveTokenExpiry));
      if (scopeMode) {
        sessionStorage.setItem(DRIVE_TOKEN_SCOPE_KEY, scopeMode);
      }
    } catch {
      // Ignore storage quota or SSR errors
    }
  } else {
    cachedDriveTokenExpiry = 0;
    try {
      sessionStorage.removeItem(DRIVE_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(DRIVE_TOKEN_EXPIRY_KEY);
      sessionStorage.removeItem(DRIVE_TOKEN_SCOPE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
}

export function getGoogleDriveTokenScope(): DriveScopeMode | null {
  if (cachedDriveToken && Date.now() < cachedDriveTokenExpiry) {
    return cachedDriveScopeMode;
  }
  try {
    const storedToken = sessionStorage.getItem(DRIVE_TOKEN_STORAGE_KEY);
    const storedExpiry = Number(sessionStorage.getItem(DRIVE_TOKEN_EXPIRY_KEY) || '0');
    const storedScope = (sessionStorage.getItem(DRIVE_TOKEN_SCOPE_KEY) as DriveScopeMode | null) || 'backup';
    if (storedToken && Date.now() < storedExpiry) {
      return storedScope;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function getGoogleDriveAccessToken(requiredScope: DriveScopeMode = 'backup'): string | null {
  if (cachedDriveToken && Date.now() < cachedDriveTokenExpiry) {
    if (requiredScope === 'full' && cachedDriveScopeMode === 'backup') {
      return null;
    }
    return cachedDriveToken;
  }
  try {
    const storedToken = sessionStorage.getItem(DRIVE_TOKEN_STORAGE_KEY);
    const storedExpiry = Number(sessionStorage.getItem(DRIVE_TOKEN_EXPIRY_KEY) || '0');
    const storedScope = (sessionStorage.getItem(DRIVE_TOKEN_SCOPE_KEY) as DriveScopeMode | null) || 'backup';
    if (storedToken && Date.now() < storedExpiry) {
      cachedDriveToken = storedToken;
      cachedDriveTokenExpiry = storedExpiry;
      cachedDriveScopeMode = storedScope;
      if (requiredScope === 'full' && storedScope === 'backup') {
        return null;
      }
      return storedToken;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function clearGoogleDriveAccessToken(): void {
  persistDriveToken(null, null);
}

export interface GoogleAuthSession {
  user: User;
  driveAccessToken: string | null;
}
const GOOGLE_WEB_CLIENT_ID =
  (firebaseConfig as { oAuthClientId?: string }).oAuthClientId ||
  '107223030727-tf1ealerg1d4rjimj1t88tefvltjj83c.apps.googleusercontent.com?project=gen-lang-client-0826929968.apps.googleusercontent.com';

const isTauriDesktop = (): boolean =>
  typeof window !== 'undefined' &&
  ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);

async function signInWithTauriExternalBrowser(
  scopes: string[]
): Promise<{ idToken: string; accessToken: string | null }> {
  if (!GOOGLE_WEB_CLIENT_ID || GOOGLE_WEB_CLIENT_ID.includes('PASTE_YOUR')) {
    throw new Error('Missing Google Web OAuth Client ID in firebaseAuth.ts.');
  }

  const { start, cancel, onUrl } = await import('@fabianlars/tauri-plugin-oauth');
  const { openUrl } = await import('@tauri-apps/plugin-opener');

  const port = await start({
    response:
      '<html><body style="font-family:sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><h2>Signed in to NoteNotes. You can close this tab.</h2></body></html>',
  });

  const redirectUri = `http://localhost:${port}`;
  const nonce = crypto.randomUUID();
  const allScopes = ['openid', 'email', 'profile', ...scopes].join(' ');

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', GOOGLE_WEB_CLIENT_ID);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'id_token token');
  authUrl.searchParams.set('scope', allScopes);
  authUrl.searchParams.set('nonce', nonce);
  authUrl.searchParams.set('prompt', 'consent');

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      void cancel(port).catch(() => {});
    };

    void onUrl((rawUrl) => {
      if (settled) return;
      const parsed = new URL(rawUrl);
      const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ''));
      const idToken = hashParams.get('id_token') || parsed.searchParams.get('id_token');
      const accessToken =
        hashParams.get('access_token') || parsed.searchParams.get('access_token');
      const error = hashParams.get('error') || parsed.searchParams.get('error');

      if (!idToken && !error) return;

      settled = true;
      cleanup();

      if (error || !idToken) {
        reject(new Error(error || 'Missing ID token from Google sign-in.'));
        return;
      }

      resolve({ idToken, accessToken });
    });

    openUrl(authUrl.toString()).catch((err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });
  });
}
}

/**
 * Signs in via system browser OAuth on Tauri desktop, or Firebase Auth popup on web.
 * Uses least-privilege 'drive.file' scope by default for upload-only backups to NoteNotes_Backup,
 * or full 'drive' scope when the user explicitly imports existing Drive folders.
 */
export async function signInWithGoogle(
  includeDriveScopes = true,
  scopeMode: DriveScopeMode = 'backup'
): Promise<GoogleAuthSession> {
  const scopes = includeDriveScopes
    ? [scopeMode === 'full' ? GOOGLE_DRIVE_SCOPE : GOOGLE_DRIVE_FILE_SCOPE]
    : [];

  if (isTauriDesktop()) {
    const { idToken, accessToken } = await signInWithTauriExternalBrowser(scopes);
    const credential = GoogleAuthProvider.credential(idToken, accessToken ?? undefined);
    const result = await signInWithCredential(auth, credential);

    if (accessToken) {
      persistDriveToken(accessToken, scopeMode);
    }

    return {
      user: result.user,
      driveAccessToken: accessToken,
    };
  }

  const provider = new GoogleAuthProvider();
  for (const scope of scopes) {
    provider.addScope(scope);
  }

  provider.setCustomParameters({
    prompt: 'consent',
    access_type: 'online',
  });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const driveAccessToken = credential?.accessToken ?? null;

  if (driveAccessToken) {
    persistDriveToken(driveAccessToken, scopeMode);
  }

  return {
    user: result.user,
    driveAccessToken,
  };
}

export async function fetchGoogleDriveToken(
  forceRefresh = false,
  scopeMode: DriveScopeMode = 'backup'
): Promise<string> {
  if (!forceRefresh) {
    const existing = getGoogleDriveAccessToken(scopeMode);
    if (existing) return existing;
  }

  const session = await signInWithGoogle(true, scopeMode);
  if (!session.driveAccessToken) {
    throw new Error('Google Drive access token was not granted. Please allow Drive permissions during sign-in.');
  }
  return session.driveAccessToken;
}

export async function signOutFirebase(): Promise<void> {
  clearGoogleDriveAccessToken();
  await signOut(auth);
}

export function subscribeToAuthState(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      clearGoogleDriveAccessToken();
    }
    callback(user);
  });
}

export function getCurrentUser(): User | null {
  return auth.currentUser;
}
