import type { MiddlewareHandler } from "hono";

// Browsers keep cookies by host, not port, so an app could set another app's session, or sign-in's. The auth proxies' cookies
// start with Mayfly's prefix, and Dex keeps its own name.
const SESSIONS = /^\s*(?:mayfly-|dex_session\s*=)/i;

/** Drops any cookie the app sets that would land on a session of Mayfly's: those are the auth proxies' and sign-in's alone. */
export function ownCookiesOnly(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const cookies = c.res.headers.getSetCookie();
    const kept = cookies.filter((cookie) => !SESSIONS.test(cookie));
    if (kept.length === cookies.length) return;
    c.res.headers.delete("set-cookie");
    for (const cookie of kept) c.res.headers.append("set-cookie", cookie);
  };
}
