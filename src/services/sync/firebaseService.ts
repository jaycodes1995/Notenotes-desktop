import {
  getFirestoreDb,
  auth,
  signInWithGoogle as firebaseSignInWithGoogle,
  signOutFirebase,
  testConnection,
  fetchGoogleDriveToken,
  getGoogleDriveAccessToken,
} from '../auth/firebaseAuth';

export { getFirestoreDb, auth, fetchGoogleDriveToken, getGoogleDriveAccessToken };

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
