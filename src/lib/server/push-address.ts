import { createECDH } from "node:crypto";
import { LOOPBACK } from "../loopback";

/** The push services of the browsers there are: Chrome and most others, Firefox, Safari, and Edge on Windows. */
const HOSTS = [/^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

type Env = Record<string, string | undefined>;

/**
 * The fake push service of the tests, if there is one. Only while the database is on this computer too, so setting the variable does
 * nothing in production, and only if it's itself on this computer.
 */
function testOrigin(env: Env): string | null {
  try {
    const test = new URL(env.PUSH_TEST_ORIGIN ?? "");
    return LOOPBACK.test(new URL(env.SUPABASE_URL ?? "").hostname) && LOOPBACK.test(test.hostname) ? test.origin : null;
  } catch {
    return null;
  }
}

/**
 * Whether messages may be sent to this address. It comes from the browser, so without this anyone with an account could have the server
 * call any address, also ones only it can reach.
 */
export function isPushEndpoint(value: unknown, env: Env = process.env): value is string {
  if (typeof value !== "string" || value.length > 2000 || !URL.canParse(value)) return false;
  const url = new URL(value);
  // What's stored is what's called.
  if (url.href !== value || url.username || url.password || url.hash) return false;
  if (url.origin === testOrigin(env)) return true;
  return url.protocol === "https:" && url.port === "" && HOSTS.some((h) => h.test(url.hostname));
}

const bytes = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? Buffer.from(value, "base64url") : null);

/** Whether a browser's keys can be used to encrypt messages for it. */
export function arePushKeys(p256dh: unknown, auth: unknown): boolean {
  const key = bytes(p256dh);
  if (key?.length !== 65 || bytes(auth)?.length !== 16) return false;
  try {
    const own = createECDH("prime256v1");
    own.generateKeys();
    // Throws if it isn't a point on the curve.
    own.computeSecret(key);
    return true;
  } catch {
    return false;
  }
}
