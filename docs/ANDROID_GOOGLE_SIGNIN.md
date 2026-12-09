# Google sign-in in the Android app

Google refuses to show its sign-in page inside a WebView, so the app does the Google step natively (Credential Manager)
and hands the ID token to the web page. The web page calls `PartnersNative.googleSignIn(clientId)` when the player taps
**Sign in with Google**, and the app answers with `window.partnersGoogleToken(idToken, error)`. Both halves now exist:
the page (`public/game/account.js`) and the app (`MainActivity.startGoogleSignIn` in the `partners-app` project).

## In Google Cloud Console
1. Keep the **Web application** client id you set as `GOOGLE_CLIENT_ID` (the server checks tokens against it, and the app
   passes the same id to Google).
2. Create an **Android** OAuth client for package `online.partners.app` with the SHA-1 of the key the app is signed with.
   Add one more for debug builds if you test those. Without this client, Google answers "no credentials" and sign-in fails.
3. Use the same signing key for every release (it is also what lets updates install over the old app).

## Rolling it out
1. Build the app (versionCode 2 or higher) and publish it with `node scripts/release-android.mjs app-release.apk <code> <name> --mandatory "Sign in with Google"`, then `npm run deploy`.
2. From then on, apps older than that build are locked out (they cannot sign in anyway) and the app's own updater offers the new one.

This has not been compiled here: build it once and try signing in on a real phone before publishing as mandatory.
