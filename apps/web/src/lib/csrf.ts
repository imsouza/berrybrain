/**
 * The name of the CSRF cookie, set when the image is built. Instances that share a domain
 * give it different names (with BERRYBRAIN_CSRF_COOKIE_NAME in the API), so that each keeps
 * its own session in the same browser.
 */
const configuredCsrfCookie = process.env.NEXT_PUBLIC_BERRYBRAIN_CSRF_COOKIE || "";
// A cookie name is a token. Any other value is ignored and the default is used.
export const CSRF_COOKIE_NAME = /^[A-Za-z0-9_-]{1,64}$/.test(configuredCsrfCookie) ? configuredCsrfCookie : "bb_csrf";

/** The value of a cookie of this page, or "" when it is not set. */
export function readCookie(name: string): string {
  if (typeof document === "undefined") return "";
  const prefix = `${name}=`;
  const found = document.cookie.split(/;\s*/).find((part) => part.startsWith(prefix));
  return found ? decodeURIComponent(found.slice(prefix.length)) : "";
}

/** The CSRF token the API set in a cookie: every request that changes something sends it back. */
export function readCsrf(): string {
  return readCookie(CSRF_COOKIE_NAME);
}
