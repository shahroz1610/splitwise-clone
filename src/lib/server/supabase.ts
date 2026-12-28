import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

/** Server-side Supabase client using the service role key. Never import this from client code. */
export function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
  }
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: fetchPastDeadlock as typeof fetch } });
  return client;
}

/**
 * Saving an expense while someone on it is being deleted can make the two wait for each other, until Postgres cancels one of them. Each
 * request is one transaction, so nothing of that one has happened, and it can be sent again now that the other one is done.
 */
async function fetchPastDeadlock(...request: Parameters<typeof fetch>) {
  const res = await fetch(...request);
  if (res.ok) return res;
  const error = await res
    .clone()
    .json()
    .catch(() => null);
  return error?.code === "40P01" ? fetch(...request) : res;
}
