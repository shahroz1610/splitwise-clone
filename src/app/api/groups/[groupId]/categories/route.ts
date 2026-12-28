import { CATEGORY_COLORS, DEFAULT_ICON, MAX_CATEGORIES, pickColor } from "@/lib/categories";
import { categoryChanges, checkLabelIsFree } from "@/lib/server/category";
import { check, HttpError, logActivity, mutation, str } from "@/lib/server/http";
import { db } from "@/lib/server/supabase";

export const POST = mutation(async (body, _ctx, { group, member }) => {
  const { icon = DEFAULT_ICON, color, ...rest } = categoryChanges(body);
  const label = rest.label ?? str(undefined, "Name");
  const existing = check(await db().from("categories").select("color, position").eq("group_id", group.id)) ?? [];
  if (existing.length >= MAX_CATEGORIES) throw new HttpError(409, `A group can have up to ${MAX_CATEGORIES} categories. Remove one first.`);

  const result = await db()
    .from("categories")
    .insert({
      group_id: group.id,
      label,
      icon,
      color: color ?? pickColor(existing, Object.keys(CATEGORY_COLORS)),
      position: Math.max(0, ...existing.map((c) => c.position)) + 1,
    })
    .select("id")
    .single();
  checkLabelIsFree(result.error, label);
  const row = check(result);
  await logActivity(group.id, member.name, { kind: "category_added", message: `Added the category “${label}”` });
  return row;
});
