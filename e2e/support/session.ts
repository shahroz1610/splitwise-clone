import type { Client } from "./client";
import { stack } from "./fixtures";

export interface Session {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

/** The session as Supabase keeps it in the browser's cookie. */
export function readSession(user: Client) {
  const [cookie, value] = [...user.cookies].find(([name]) => name.includes("auth-token"))!;
  return { cookie, data: JSON.parse(Buffer.from(value.replace("base64-", ""), "base64url").toString()) as Session };
}
export function writeSession(user: Client, cookie: string, session: Session) {
  user.cookies.set(cookie, `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`);
}

/** Ask the Auth server itself for a new session, as someone who copied the refresh token would. */
export async function refresh(session: Session) {
  const res = await fetch(`${stack.apiUrl}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: stack.anonKey, "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: session.refresh_token }),
  });
  return { status: res.status, data: await res.json() };
}
