import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Account, DefaultSplit, Member, Settings } from "../types";
import { check } from "./check";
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
    email,
    name: String(meta.full_name ?? meta.name ?? email.split("@")[0] ?? "Me"),
    avatar_url: (meta.avatar_url ?? meta.picture ?? null) as string | null,
  };
}

/** The part of the user the browser may see: everything except their auth user id. */
export function publicAccount({ email, name, avatar_url }: AuthUser): Account {
  return { email, name, avatar_url };
}

export interface GroupContext {
  id: string;
  settings: Settings;
  defaultSplit: DefaultSplit | null;
  /** Everyone in the group, archived people included, oldest first. */
  members: Map<string, Member>;
}

/** A signed-in user together with the group they are an active member of. */
export interface Viewer {
  user: AuthUser;
  member: Member;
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
    Promise.all([db().from("groups").select("name, currency, simplify_debts, default_split").eq("id", groupId).maybeSingle(), allGroupRows<MemberRow>("members", "*", groupId)]),
  );
  const group = check(groupRes) as { name: string; currency: string; simplify_debts: boolean; default_split: DefaultSplit | null } | null;
  const own = rows.find((m) => m.auth_user_id === user.id);
  if (!group || !own || own.archived) return null;

  rows.sort((a, b) => compare(a.created_at, b.created_at) || compare(a.id, b.id));
  const members = new Map(rows.map((row) => [row.id, publicMember(row)]));
  return {
    user,
    member: members.get(own.id)!,
    group: {
      id: groupId,
      settings: { group_name: group.name, currency: group.currency, simplify_debts: group.simplify_debts },
      defaultSplit: group.default_split,
      members,
    },
  };
}

type MemberRow = Omit<Member, "linked"> & { auth_user_id: string | null; group_id: string };

/** Drop the auth user id: the browser only needs to know who has joined. */
function publicMember({ id, name, color, archived, created_at, email, avatar_url, auth_user_id }: MemberRow): Member {
  return { id, name, color, archived, created_at, email, avatar_url, linked: Boolean(auth_user_id) };
}

function digest(s: string) {
  return createHmac("sha256", "splitwise-clone:v1").update(s).digest();
}

/** Check the passcode that lets someone with no group create one. Never matches if GROUP_PASSCODE isn't configured. */
export function passcodeMatches(input: string): boolean {
  const expected = process.env.GROUP_PASSCODE;
  if (!expected) return false;
  return timingSafeEqual(digest(input), digest(expected));
}
