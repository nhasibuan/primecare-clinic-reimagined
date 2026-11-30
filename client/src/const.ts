import { OAUTH_STATE_COOKIE, encodeOAuthState } from "@shared/const";

export { COOKIE_NAME } from "@shared/const";

/** Default WhatsApp signature used when the clinic has not saved one yet. */
export const DEFAULT_WHATSAPP_SIGNATURE =
  "Salam hangat,\nTim Klinik Berkat Insani\nKelumpang Hilir, Kotabaru";

// Start the Manus OAuth login. Call this from an event handler or effect at the
// moment you want to navigate, e.g. `onClick={() => startLogin()}`.
//
// It has SIDE EFFECTS — it mints a one-time nonce, writes the __Host- state
// cookie, and navigates immediately — so the cookie nonce always matches the
// `state` it sends. Do NOT call it during render (no `href={startLogin()}` /
// `loginUrl={...}`): each call overwrites the cookie, so a stray render-phase
// call would desync it from an in-flight login and the callback would reject it
// with "invalid oauth state". It returns void by design, so there is no URL to
// stash across renders.
export const startLogin = () => {
  // Dev mode: use local dev login endpoint (no Manus OAuth required)
  if (import.meta.env.DEV) {
    window.location.href = "/api/dev/login";
    return;
  }

  // Self-hosted admin login (default when no OAuth portal is configured via
  // VITE_AUTH_MODE=oauth + VITE_OAUTH_PORTAL_URL).
  if (import.meta.env.VITE_AUTH_MODE !== "oauth") {
    window.location.href = "/login";
    return;
  }

  // Production: use Manus OAuth portal
  const oauthPortalUrl = import.meta.env.VITE_OAUTH_PORTAL_URL;
  const appId = import.meta.env.VITE_APP_ID;
  const redirectUri = `${window.location.origin}/api/oauth/callback`;

  const nonce = crypto.randomUUID();
  document.cookie = `${OAUTH_STATE_COOKIE}=${nonce}; Path=/; Max-Age=600; SameSite=None; Secure`;
  const state = encodeOAuthState({ redirectUri, nonce });

  const url = new URL(`${oauthPortalUrl}/app-auth`);
  url.searchParams.set("appId", appId);
  url.searchParams.set("redirectUri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("type", "signIn");

  window.location.href = url.toString();
};
