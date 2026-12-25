import { LOOPBACK } from "../loopback";

/**
 * Where a stand-in of the tests for a service of others is, if there's one in this variable. Only while the database is on this computer too, so setting
 * the variable does nothing in production, and only if it's itself on this computer.
 */
export function testOrigin(name: "PUSH_TEST_ORIGIN" | "OPENROUTER_TEST_ORIGIN" | "RATES_TEST_ORIGIN", env: Record<string, string | undefined>): string | null {
  try {
    const test = new URL(env[name] ?? "");
    return LOOPBACK.test(new URL(env.SUPABASE_URL ?? "").hostname) && LOOPBACK.test(test.hostname) ? test.origin : null;
  } catch {
    return null;
  }
}
