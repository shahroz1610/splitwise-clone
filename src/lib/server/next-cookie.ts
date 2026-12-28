import "server-only";
import { cookies } from "next/headers";
import { safeNextPath } from "../next-path";

const NAME = "splitwisely-next";

/**
 * Remember where to go once sign-in comes back through /auth/callback. A cookie rather than a parameter on
 * the callback URL: Supabase only redirects to exact allowlisted URLs, and invite codes stay out of Google's hands.
 */
export async function rememberNext(value: unknown) {
  const path = safeNextPath(value);
  const store = await cookies();
  // Also clears a leftover from an earlier attempt. Lasts as long as an emailed confirmation.
  store.set(NAME, path, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/auth", maxAge: path === "/" ? 0 : 3600 });
}

/** Read the remembered path once. Validated again, since cookies can be tampered with. */
export async function takeNext(): Promise<string> {
  const store = await cookies();
  const path = safeNextPath(store.get(NAME)?.value);
  store.set(NAME, "", { path: "/auth", maxAge: 0 });
  return path;
}
