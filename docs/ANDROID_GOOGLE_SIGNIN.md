# Google sign-in in the Android app

Google refuses to show its sign-in page inside a WebView, so the app does the Google step natively and hands the
resulting ID token to the web page. The web side is already done: it exposes `window.partnersGoogleToken(idToken, error)`
and calls `PartnersNative.googleSignIn(clientId)` when the player taps **Sign in with Google**.

## In Google Cloud Console
1. Keep the **Web application** client id you set as `GOOGLE_CLIENT_ID` (the server checks tokens against it).
2. Create an **Android** OAuth client for package `online.partners.app` with the SHA-1 of the key you sign the app with
   (and one more for debug builds if you test those).

## In the Android wrapper
Dependencies (versions may have moved on; use current ones):

```
implementation("androidx.credentials:credentials:1.3.0")
implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
```

Add this method to the class you already expose with `addJavascriptInterface(..., "PartnersNative")`:

```kotlin
@JavascriptInterface
fun googleSignIn(webClientId: String) {
    activity.runOnUiThread {
        val request = GetCredentialRequest.Builder()
            .addCredentialOption(GetSignInWithGoogleOption.Builder(webClientId).build())
            .build()
        activity.lifecycleScope.launch {
            val script = try {
                val result = CredentialManager.create(activity).getCredential(activity, request)
                val token = GoogleIdTokenCredential.createFrom(result.credential.data).idToken
                "window.partnersGoogleToken(${JSONObject.quote(token)}, null)"
            } catch (e: Exception) {
                "window.partnersGoogleToken(null, ${JSONObject.quote(e.message ?: "Sign-in was cancelled")})"
            }
            webView.evaluateJavascript(script, null)
        }
    }
}
```

This has not been compiled here: treat it as a starting point. The ID token's audience is the web client id, which is
exactly what the server checks, and the login cookie it sets lives in the WebView like the guest cookie already does.
