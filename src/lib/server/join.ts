import "server-only";
import type { Member } from "../types";
import type { AuthUser } from "./auth";
import { check, HttpError } from "./http";
import { allGroupRows, compare } from "./rows";
import { db } from "./supabase";

type MemberRow = Pick<Member, "id" | "name" | "color" | "archived" | "created_at"> & { auth_user_id: string | null };

/**
 * The group an invite code opens, everyone in it, and the user's own row there if they have one.
 * Unknown, malformed and replaced codes all get the same 404. Codes must never be logged.
 */
export async function openInvite(code: unknown, user: AuthUser) {
  const group =
    typeof code === "string" && /^[0-9a-f]{32}$/.test(code)
      ? (check(await db().rpc("group_by_invite", { p_invite_code: code }).maybeSingle()) as { id: string; name: string } | null)
      : null;
  if (!group) throw new HttpError(404, "This invite link isn't valid. It may have been replaced, so ask for a new one.");
  const members = await allGroupRows<MemberRow>("members", "id, name, color, archived, created_at, auth_user_id", group.id);
  members.sort((a, b) => compare(a.created_at, b.created_at) || compare(a.id, b.id));
  return { group, members, own: members.find((m) => m.auth_user_id === user.id) ?? null };
}
