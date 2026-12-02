import {
  getFirestoreDb,
  auth,
  signInWithGoogle as firebaseSignInWithGoogle,
  reconnectGoogleDriveSession,
  signOutFirebase,
  testConnection,
  fetchGoogleDriveToken,
  getGoogleDriveAccessToken,
  isGoogleDriveTokenExpired,
  markGoogleDriveTokenExpired,
  subscribeToDriveAuthChanges,
  GDRIVE_EXPIRED_MESSAGE,
} from '../auth/firebaseAuth';

export {
  getFirestoreDb,
  auth,
  fetchGoogleDriveToken,
  getGoogleDriveAccessToken,
  reconnectGoogleDriveSession,
  isGoogleDriveTokenExpired,
  markGoogleDriveTokenExpired,
  subscribeToDriveAuthChanges,
  GDRIVE_EXPIRED_MESSAGE,
};

export async function signInWithGoogle() {
  const session = await firebaseSignInWithGoogle(true);
  return session.user;
}

export async function logoutFirebase() {
  await signOutFirebase();
}

export async function testFirebaseConnection(): Promise<boolean> {
  return await testConnection();
}
