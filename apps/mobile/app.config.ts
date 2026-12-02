// Adds build-time settings to app.json. Nothing here is secret: OAuth client IDs and the API
// address end up inside the app anyway.
import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const iosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '';
  // Google's iOS SDK returns to the app through the iOS client ID, reversed:
  // 1234-abc.apps.googleusercontent.com -> com.googleusercontent.apps.1234-abc
  const iosUrlScheme = iosClientId ? `com.googleusercontent.apps.${iosClientId.replace(/\.apps\.googleusercontent\.com$/, '')}` : '';
  return {
    ...(config as ExpoConfig),
    // Android needs no plugin options (autolinking is enough). iOS needs the URL scheme, so the
    // plugin is added once an iOS client ID is set.
    plugins: [...(config.plugins ?? []), ...(iosUrlScheme ? [['@react-native-google-signin/google-signin', { iosUrlScheme }] as [string, object]] : [])],
  };
};
