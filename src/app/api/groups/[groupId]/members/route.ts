import { pickColor } from "@/lib/categories";
import { check, HttpError, logActivity, mutation, str } from "@/lib/server/http";
import { db } from "@/lib/server/supabase";

export const POST = mutation(async (body, _ctx, { group, member }) => {
  const name = str(body.name, "Name", { max: 60 });
  const existing = [...group.members.values()];
  if (existing.some((m) => m.name.toLowerCase() === name.toLowerCase())) {
    throw new HttpError(409, `${name} is already in the group.`);
  }

  const row = check(
    await db()
      .from("members")
      .insert({ group_id: group.id, name, color: pickColor(existing) })
      .select("id")
      .single(),
  );
  await logActivity(group.id, member.name, { kind: "member_added", message: `Added ${name} to the group` });
  return row;
});
