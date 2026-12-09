// Thin bridge to the Android wrapper (a WebView that exposes "PartnersNative"). In a normal browser every call
// degrades gracefully: vibration uses the Vibration API where it exists and notifications are simply skipped.
const bridge = globalThis.PartnersNative;

export const inApp = Boolean(bridge);

const call = (name, ...args) => {
  try {
    bridge?.[name]?.(...args);
    return Boolean(bridge?.[name]);
  } catch {
    return false;
  }
};

export function vibrate(pattern) {
  if (matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  if (call('vibrate', pattern.join(','))) return;
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* vibration is optional */
  }
}

export const notify = (title, body, tag) => call('notify', title, body, tag);
/** Saves a picture to the phone's gallery from inside the Android app (browser downloads of generated files don't work in a WebView). */
export const saveImage = (name, base64) => call('saveImage', name, base64);
export const setActive = (active) => call('setActive', Boolean(active));
export const setVoice = (active) => call('setVoice', Boolean(active));
/** Starts Google sign-in inside the Android app. The app answers by calling window.partnersGoogleToken(idToken, errorMessage). */
export const googleSignIn = (clientId) => call('googleSignIn', clientId);

// Haptic patterns, in milliseconds (vibrate, pause, vibrate, …).
export const HAPTICS = {
  lost: [70, 45, 70, 45, 190], // you or your partner lost a marble (sent home)
};
