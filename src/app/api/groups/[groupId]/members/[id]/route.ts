import { memberStats } from "@/lib/balances";
import { check, HttpError, logActivity, mutation, str } from "@/lib/server/http";
import { catchUp } from "@/lib/server/schedule";
import { loadLedger } from "@/lib/server/state";
import { db } from "@/lib/server/supabase";

type Ctx = RouteContext<"/api/groups/[groupId]/members/[id]">;

export const PATCH = mutation<Ctx>(async (body, ctx, viewer) => {
  const { id } = await ctx.params;
  const { group } = viewer;
  const member = group.members.get(id);
  if (!member) throw new HttpError(404, "Person not found.");
  const update: Record<string, unknown> = {};
  const messages: string[] = [];

  if (body.name !== undefined) {
    const name = str(body.name, "Name", { max: 60 });
    if (name !== member.name) {
      if ([...group.members.values()].some((m) => m.id !== id && m.name.toLowerCase() === name.toLowerCase())) {
        throw new HttpError(409, `${name} is already in the group.`);
      }
      update.name = name;
      messages.push(`Renamed ${member.name} to ${name}`);
    }
  }
  if (typeof body.archived === "boolean" && body.archived !== member.archived) {
    // What's due by now is from before this: with them in it, or left out if they had already gone.
    await catchUp(viewer);
    if (body.archived) {
      if (id === viewer.member.id) throw new HttpError(409, "You can't remove yourself from the group.");
      const { expenses, payments } = await loadLedger(group.id);
      if (memberStats([id], expenses, payments).get(id)!.net !== 0) {
        throw new HttpError(409, `${member.name} needs to be settled up before being removed.`);
      }
    }
    update.archived = body.archived;
    messages.push(body.archived ? `Removed ${member.name} from the group` : `Restored ${member.name} to the group`);
  }
  if (Object.keys(update).length === 0) return { ok: true };

  check(await db().from("members").update(update).eq("group_id", group.id).eq("id", id));
  for (const message of messages) await logActivity(group.id, viewer.member.name, { kind: "member_updated", message });
});

/** Hard delete only works for people with no history; others should be archived instead. */
export const DELETE = mutation<Ctx>(async (_body, ctx, viewer) => {
  const { id } = await ctx.params;
  const { group } = viewer;
  const member = group.members.get(id);
  if (!member) throw new HttpError(404, "Person not found.");
  if (id === viewer.member.id) throw new HttpError(409, "You can't remove yourself from the group.");
  const result = await db().from("members").delete().eq("group_id", group.id).eq("id", id);
  // Foreign keys from payers, splits, schedules, payments and comments block the delete when there is any history, deleted or not.
  if (result.error?.code === "23503")
    throw new HttpError(
      409,
      `${member.name} has expenses, payments or comments, so they can only be archived. Deleted expenses and payments count, because they can be restored, and so do expenses that repeat.`,
    );
  check(result);
  await logActivity(group.id, viewer.member.name, { kind: "member_removed", message: `Removed ${member.name} from the group` });
});
