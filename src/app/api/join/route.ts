import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import { pickColor } from "@/lib/categories";
import { errorResponse, HttpError, json, logActivity, readBody, requireUser, str } from "@/lib/server/http";
import { openInvite } from "@/lib/server/join";
import { isUuid } from "@/lib/server/rows";
import { db } from "@/lib/server/supabase";

/**
 * Step 2 of joining: link this account to an existing unclaimed member
 * (`member_id`) or create a new member (`name`). Only ever needed once per account and group.
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await readBody(req);
    const { group, members, own } = await openInvite(body.code, user);
    if (own?.archived) throw new HttpError(403, "You were removed from this group. Ask a member to restore you.");
    if (own) throw new HttpError(409, "You've already joined this group.");
    const profile = { auth_user_id: user.id, email: user.email, avatar_url: user.avatar_url };

    let result: PostgrestSingleResponse<{ name: string } | null>;
    if (body.member_id) {
      if (!isUuid(body.member_id)) throw new HttpError(400, "Choose who you are.");
      result = await db()
        .from("members")
        .update(profile)
        .eq("group_id", group.id)
        .eq("id", body.member_id)
        .is("auth_user_id", null)
        .eq("archived", false)
        .select("name")
        .maybeSingle();
    } else {
      const name = str(body.name, "Name", { max: 60 });
      if (members.some((m) => m.name.toLowerCase() === name.toLowerCase())) {
        throw new HttpError(409, `${name} is already in the group — pick them from the list, or use a different name.`);
      }
      result = await db()
        .from("members")
        .insert({ group_id: group.id, name, color: pickColor(members), ...profile })
        .select("name")
        .single();
    }
    // The unique (group_id, auth_user_id) constraint catches two joins racing each other.
    if (result.error?.code === "23505") throw new HttpError(409, "You've already joined this group.");
    if (result.error) throw new HttpError(500, result.error.message);
    if (!result.data) throw new HttpError(409, "Someone else has already claimed that person. Pick another or join as new.");

    const { name } = result.data;
    await logActivity(group.id, name, { kind: "member_added", message: `${name} joined the group (${user.email})` });
    return json({ group_id: group.id });
  } catch (err) {
    return errorResponse(err);
  }
}
