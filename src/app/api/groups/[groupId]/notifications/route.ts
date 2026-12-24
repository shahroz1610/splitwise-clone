import { check, HttpError, mutation } from "@/lib/server/http";
import { db } from "@/lib/server/supabase";

/** Turn this group's notifications on or off, for yourself, on all your devices. */
export const PATCH = mutation(async (body, _ctx, { group, member }) => {
  if (typeof body.on !== "boolean") throw new HttpError(400, "Choose on or off.");
  check(await db().from("members").update({ notifications: body.on }).eq("group_id", group.id).eq("id", member.id));
});
