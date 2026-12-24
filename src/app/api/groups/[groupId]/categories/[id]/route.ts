import { GENERAL } from "@/lib/categories";
import { categoryChanges, checkLabelIsFree, isCategoryId } from "@/lib/server/category";
import { check, HttpError, logActivity, mutation } from "@/lib/server/http";
import { db } from "@/lib/server/supabase";
import type { Category } from "@/lib/types";

type Ctx = RouteContext<"/api/groups/[groupId]/categories/[id]">;

export const PATCH = mutation<Ctx>(async (body, ctx, { group, member }) => {
  const { id } = await ctx.params;
  const before = isCategoryId(id)
    ? (check(await db().from("categories").select("id, label, icon, color").eq("group_id", group.id).eq("id", id).maybeSingle()) as Category | null)
    : null;
  if (!before) throw new HttpError(404, "Category not found.");
  const after = { ...before, ...categoryChanges(body) };
  const renamed = after.label !== before.label;
  if (!renamed && after.icon === before.icon && after.color === before.color) return;

  const { label, icon, color } = after;
  const result = await db().from("categories").update({ label, icon, color }).eq("group_id", group.id).eq("id", id).select("id").maybeSingle();
  checkLabelIsFree(result.error, label);
  // Someone else may have removed it since it was read.
  if (!check(result)) throw new HttpError(404, "Category not found.");
  await logActivity(group.id, member.name, {
    kind: "category_updated",
    message: renamed ? `Renamed the category “${before.label}” to “${label}”` : `Changed how the category “${label}” looks`,
  });
});

/** Its expenses move to General. */
export const DELETE = mutation<Ctx>(async (_body, ctx, { group, member }) => {
  const { id } = await ctx.params;
  if (!isCategoryId(id)) throw new HttpError(404, "Category not found.");
  if (id === GENERAL) throw new HttpError(409, "This category can't be removed, because expenses from removed ones go here. You can rename it.");
  const { data, error } = await db().rpc("remove_category", { p_group_id: group.id, p_id: id, p_actor_name: member.name });
  if (error?.message.includes("not found")) throw new HttpError(404, "Category not found.");
  if (error) throw new HttpError(500, error.message);
  return { moved: data as number };
});
