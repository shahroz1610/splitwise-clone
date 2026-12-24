import "server-only";
import { formatMoney } from "../money";
import type { Expense, Payment } from "../types";
import type { Viewer } from "./auth";
import { describeExpense } from "./expense";
import { check, HttpError } from "./http";
import { isUuid } from "./rows";
import { db } from "./supabase";

type Item = { expense_id: string; payment_id: null } | { expense_id: null; payment_id: string };

/** What the item is called in the activity log, deleted or not. Null if the group doesn't have it. */
async function describe(item: Item, { group }: Viewer): Promise<string | null> {
  const { currency } = group.settings;
  if (item.expense_id !== null) {
    const query = db().from("expenses").select("kind, description, amount_cents").eq("group_id", group.id).eq("id", item.expense_id);
    const row = check(await query.maybeSingle()) as Pick<Expense, "kind" | "description" | "amount_cents"> | null;
    return row && describeExpense(row, currency);
  }
  const query = db().from("payments").select("from_member, to_member, amount_cents").eq("group_id", group.id).eq("id", item.payment_id);
  const row = check(await query.maybeSingle()) as Pick<Payment, "from_member" | "to_member" | "amount_cents"> | null;
  const name = (id: string) => group.members.get(id)?.name ?? "?";
  return row && `payment: ${name(row.from_member)} → ${name(row.to_member)} ${formatMoney(row.amount_cents, currency)}`;
}

/** Returns false if there was nothing to do, see set_deleted in the database. */
async function setDeleted(item: Item, deleted: boolean, viewer: Viewer): Promise<boolean> {
  const what = await describe(item, viewer);
  if (!what) return false;
  return check(
    await db().rpc("set_deleted", {
      p_group_id: viewer.group.id,
      p_expense_id: item.expense_id,
      p_payment_id: item.payment_id,
      p_deleted: deleted,
      p_actor_name: viewer.member.name,
      p_activity_message: `${deleted ? "Deleted" : "Restored"} ${what}`,
    }),
  ) as boolean;
}

export async function deleteExpense(id: string, viewer: Viewer) {
  if (!isUuid(id) || !(await setDeleted({ expense_id: id, payment_id: null }, true, viewer))) throw new HttpError(404, "Expense not found.");
}

export async function deletePayment(id: string, viewer: Viewer) {
  if (!isUuid(id) || !(await setDeleted({ expense_id: null, payment_id: id }, true, viewer))) throw new HttpError(404, "Payment not found.");
}

/** Restore what an activity entry says was deleted. Nothing happens if it's already back, for example after pressing twice. */
export async function restoreFrom(activityId: string, viewer: Viewer) {
  const entry = /^\d{1,18}$/.test(activityId)
    ? (check(
        await db()
          .from("activity")
          .select("expense_id, payment_id")
          .eq("group_id", viewer.group.id)
          .eq("id", activityId)
          .in("kind", ["expense_deleted", "payment_deleted"])
          .maybeSingle(),
      ) as Item | { expense_id: null; payment_id: null } | null)
    : null;
  if (!entry) throw new HttpError(404, "There's nothing to restore here.");
  if (entry.expense_id === null && entry.payment_id === null) throw new HttpError(409, "This was deleted before deleted items were kept, so it can't be restored.");
  return { restored: await setDeleted(entry as Item, false, viewer) };
}
