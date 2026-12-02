// Google sign-in with Google's native SDK (@react-native-google-signin/google-signin). The app
// gets a Google ID token whose audience is our *web* client ID; the API checks its signature
// and audience (GOOGLE_CLIENT_IDS) before trusting the email in it.
import { Platform } from 'react-native';

export const GOOGLE_WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';
export const GOOGLE_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '';

/** Sign-in works only in a native build with the web client ID set (and the iOS one on iPhone). */
export const googleReady = Platform.OS !== 'web' && GOOGLE_WEB_CLIENT_ID !== '' && (Platform.OS !== 'ios' || GOOGLE_IOS_CLIENT_ID !== '');

let configured = false;

/** Returns the ID token, null if the person closed the Google sheet. Throws with a readable message. */
export async function signInWithGoogle(): Promise<string | null> {
  const lib = require('@react-native-google-signin/google-signin') as typeof import('@react-native-google-signin/google-signin');
  const { GoogleSignin, isSuccessResponse, isErrorWithCode, statusCodes } = lib;
  if (!configured) {
    GoogleSignin.configure({ webClientId: GOOGLE_WEB_CLIENT_ID, ...(GOOGLE_IOS_CLIENT_ID ? { iosClientId: GOOGLE_IOS_CLIENT_ID } : {}), scopes: ['email'] });
    configured = true;
  }
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const r = await GoogleSignin.signIn();
    if (!isSuccessResponse(r)) return null;
    if (!r.data.idToken) throw new Error('Google sign-in returned no ID token. Check the web client ID.');
    return r.data.idToken;
  } catch (err) {
    if (isErrorWithCode(err)) {
      if (err.code === statusCodes.IN_PROGRESS) return null;
      if (err.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) throw new Error('Google Play services are needed to sign in.', { cause: err });
    }
    throw err instanceof Error ? err : new Error('Google sign-in failed. Please try again.', { cause: err });
  }
}
