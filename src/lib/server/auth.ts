import "server-only";
import { createHash } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Account, DefaultSplit, LiveAccess, Member, Settings } from "../types";
import { check } from "./check";
import { HttpError } from "./errors";
import { timed } from "./http-timing";
import { allGroupRows, compare, isUuid } from "./rows";
import { db } from "./supabase";

export function authEnv() {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY must be set.");
  return { url, anonKey };
}

/** Supabase Auth client bound to this request's cookies (Google or email session). */
export async function authClient() {
  const { url, anonKey } = authEnv();
  const store = await cookies();
  return createServerClient(url, anonKey, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Called from a context that can't set cookies; the proxy refreshes the session instead.
        }
      },
    },
  });
}

export interface AuthUser extends Account {
  id: string;
  /** This sign-in, which may have ended by now: the token is only checked for whether it was real. */
  session_id: string;
}

/** The signed-in account, or null when signed out. */
export async function getUser(): Promise<AuthUser | null> {
  const supabase = await authClient();
  // getClaims verifies the JWT signature locally (cached JWKS) instead of calling the Auth server.
  const { data, error } = await timed("auth getClaims", supabase.auth.getClaims());
  const c = data?.claims;
  if (error || !c?.sub) return null;
  const meta = (c.user_metadata ?? {}) as Record<string, unknown>;
  const email = typeof c.email === "string" ? c.email : "";
  return {
    id: c.sub,
    session_id: String(c.session_id ?? ""),
    email,
    name: String(meta.full_name ?? meta.name ?? email.split("@")[0] ?? "Me"),
    avatar_url: (meta.avatar_url ?? meta.picture ?? null) as string | null,
  };
}

/** Whether someone's sign-in is still going. After signing out, here or everywhere, a copy of the token stays valid for a while. */
export async function isLiveSession({ id, session_id }: AuthUser): Promise<boolean> {
  return isUuid(session_id) && (check(await db().rpc("is_live_session", { p_user_id: id, p_session_id: session_id })) as boolean);
}

/**
 * What this sign-in needs to connect to Supabase Realtime itself. The token is the one it has anyway, in a cookie that scripts can read, and it only opens what the
 * database lets signed-in accounts do: listen. Never the refresh token, which would go on working. Nothing for a sign-in that has ended.
 */
export async function liveAccess(user: AuthUser): Promise<LiveAccess> {
  const { url, anonKey } = authEnv();
  // `user` comes from checking the token in this very session.
  const { data } = await (await authClient()).auth.getSession();
  if (!data.session || !(await isLiveSession(user))) throw new HttpError(401, "Sign in to continue.");
  const { access_token, expires_at = 0 } = data.session;
  return { url, key: anonKey, token: access_token, valid_for: Math.max(0, expires_at - Math.floor(Date.now() / 1000)), account: accountKey(user) };
}

/** The part of the user the browser may see: everything except the ids. */
export function publicAccount({ email, name, avatar_url }: AuthUser): Account {
  return { email, name, avatar_url };
}

/** Tells accounts apart in the browser without giving it an id. */
export const accountKey = ({ id }: AuthUser) => createHash("sha256").update(`account ${id}`).digest("base64url").slice(0, 22);

export interface GroupContext {
  id: string;
  settings: Settings;
  defaultSplit: DefaultSplit | null;
  /** Whether there are repeating expenses to create first, see `catchUp`. */
  hasDue: boolean;
  /** Everyone in the group, archived people included, oldest first. */
  members: Map<string, Member>;
}

/** A signed-in user together with the group they are an active member of. */
export interface Viewer {
  user: AuthUser;
  member: Member;
  /** Whether they want notifications about this group. */
  notifications: boolean;
  group: GroupContext;
}

/**
 * Load a group for one of its active members. Returns null when the group doesn't exist, when the user
 * isn't in it and when they were archived, so callers can't tell those cases apart.
 */
export async function getViewer(user: AuthUser, groupId: string): Promise<Viewer | null> {
  if (!isUuid(groupId)) return null;
  // One wave: the group plus every member (the viewer is among them), so mutations need no further lookups.
  const [groupRes, rows] = await timed(
    "viewer group+members",
    Promise.all([
      db().from("groups").select("name, currency, simplify_debts, default_split, has_due_expenses").eq("id", groupId).maybeSingle(),
      allGroupRows<MemberRow>("members", "*", groupId),
    ]),
  );
  const group = check(groupRes) as { name: string; currency: string; simplify_debts: boolean; default_split: DefaultSplit | null; has_due_expenses: boolean } | null;
  const own = rows.find((m) => m.auth_user_id === user.id);
  if (!group || !own || own.archived) return null;

  rows.sort((a, b) => compare(a.created_at, b.created_at) || compare(a.id, b.id));
  const members = new Map(rows.map((row) => [row.id, publicMember(row)]));
  return {
    user,
    member: members.get(own.id)!,
    notifications: own.notifications,
    group: {
      id: groupId,
      settings: { group_name: group.name, currency: group.currency, simplify_debts: group.simplify_debts },
      defaultSplit: group.default_split,
      hasDue: group.has_due_expenses,
      members,
    },
  };
}

type MemberRow = Omit<Member, "linked"> & { auth_user_id: string | null; group_id: string; notifications: boolean };

/** Drop the auth user id: the browser only needs to know who has joined. */
function publicMember({ id, name, color, archived, created_at, email, avatar_url, auth_user_id }: MemberRow): Member {
  return { id, name, color, archived, created_at, email, avatar_url, linked: Boolean(auth_user_id) };
}
