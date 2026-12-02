# Google sign-in for the mobile app: setup

The app signs in with Google's native SDK (`@react-native-google-signin/google-signin`). This gives the app a **Google ID token**, which the API checks before it trusts the email inside.

The API checks:

- Google's signature on the token.
- That the token was issued to **our** web client ID (`GOOGLE_CLIENT_IDS`).
- That the token hasn't expired.
- That the email is verified.
- That the email is on `ALLOWED_EMAILS`.

Total time: about 30 minutes. You need a Google account that can create a Google Cloud project.

## 1. Create the Google Cloud project

1. Open <https://console.cloud.google.com/> and choose **Select a project → New project**.
2. Name it `Blift`, then choose **Create**, then select it.

## 2. Set up the consent screen (Google Auth Platform)

In the left menu, choose **APIs & Services → OAuth consent screen**. Newer consoles call this **Google Auth Platform**. Choose **Get started**.

1. **App information**
   - App name: `Blift`.
   - User support email: your email.
2. **Audience:** **External**.
3. **Contact information:** your email.
4. Agree to the policy and choose **Create**.
5. Under **Branding**, fill in the following. These are needed before you publish.
   - App home page.
   - Privacy policy link.
   - Optional: a 120×120 logo. A logo means Google must verify the brand, which takes a few days. You can skip the logo for now.
6. Under **Data access**, choose **Add or remove scopes**. Tick `openid` and `.../auth/userinfo.email`, then save. Both are non-sensitive, so no Google review is needed.
7. Under **Audience**, while the app is in **Testing**, add the Gmail addresses that will test it under **Test users** (up to 100). Only those accounts can sign in.
   - When you launch, choose **Publish app**.

## 3. Create three OAuth clients

Go to **Clients → Create client**. Create all three; each one has a different job.

### a) Web client (the one the API checks)

- Application type: **Web application**.
- Name: `Blift API`.
- Leave the authorised origins and redirect URIs empty.
- Choose **Create** and copy the **Client ID** (`…apps.googleusercontent.com`). It is used twice:
  - In the app, as `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`.
  - In the API, as `GOOGLE_CLIENT_IDS`.

This is not a secret. Google shows you a client *secret* too; Blift doesn't need it, so don't copy it anywhere.

### b) Android client (one per signing key)

- Application type: **Android**.
- Package name: `app.blift`.
- SHA-1 certificate fingerprint: the fingerprint of the key that signs the build you will install. Each key needs its own Android client:

| Build | How to get the SHA-1 |
| --- | --- |
| Local dev build (`npx expo run:android`) | After `npx expo prebuild`: `keytool -list -v -keystore apps/mobile/android/app/debug.keystore -alias androiddebugkey -storepass android -keypass android`, then copy the `SHA1:` line |
| EAS build (`eas build -p android`) | `cd apps/mobile && npx eas credentials -p android`, choose the build profile, then copy **SHA1 Fingerprint** |
| From Google Play (internal testing or production) | Play Console → your app → **Test and release → Setup → App integrity → App signing key certificate → SHA-1** |

Nothing from the Android client goes into the app. Google recognises the app by package name and SHA-1. If they don't match, sign-in fails with `DEVELOPER_ERROR`.

### c) iOS client

- Application type: **iOS**.
- Bundle ID: `app.blift`.
- Copy the **Client ID** into the app as `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`.
- The app's build settings turn it into the URL scheme iOS needs (`com.googleusercontent.apps.…`). See `apps/mobile/app.config.ts`.

## 4. Put the IDs in place

### App

Create `apps/mobile/.env.local`. Git ignores this file, though nothing in it is secret.

```sh
EXPO_PUBLIC_API_URL=https://<your API address>
EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=<web client ID from 3a>
EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID=<iOS client ID from 3c>
```

For EAS builds, set the same three as EAS environment variables (`npx eas env:create`), or keep them in `.env.local` when building locally.

### API

In `infra/local.env`:

```sh
GOOGLE_CLIENT_IDS=<web client ID from 3a>
ALLOWED_EMAILS=you@gmail.com,cofounder@gmail.com   # or * to let any verified Google account in
```

Then deploy (`ENV=dev infra/scripts/10-deploy.sh --apply`). That sets both settings on the API.

## 5. Build and test

```sh
cd apps/mobile
npx expo prebuild --clean          # creates android/ and ios/ with the sign-in settings
npx expo run:android               # phone with USB debugging, or an emulator image that has Google Play
# iOS (Mac with Xcode): npx expo run:ios
```

In the app, go through to **Save your look** and tap **Continue with Google**. Pick an account; the app should move on to **Add a full-length photo**.

If it doesn't:

| What you see | Cause |
| --- | --- |
| `DEVELOPER_ERROR` (Android) | Package name or SHA-1 doesn't match an Android client, or the web client ID is wrong |
| "Google sign-in isn't set up in this build" | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` (or the iOS ID on iPhone) wasn't set when the app was built |
| Photo upload says "Please sign in again." (401) | The API's `GOOGLE_CLIENT_IDS` doesn't contain the web client ID |
| "…is not on the access list yet." (403) | The email isn't in `ALLOWED_EMAILS` |
| Google says the app is being tested | The account isn't a test user (step 2.7), or the app isn't published |

Until all of this is set up, **"I have an access code"** still works, using the API's `TRY_ACCESS_CODE`.
