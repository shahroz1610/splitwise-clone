import "server-only";
import { formatMoney } from "../money";
import type { Activity, DeletedItems, Expense, Payment } from "../types";
import type { Viewer } from "./auth";
import { describeExpense, type OriginalColumns, originalOf } from "./expense";
import { check, HttpError } from "./http";
import { expenseTouched, paymentTouched } from "./notify";
import { isUuid } from "./rows";
import { db } from "./supabase";

const ACTIVITY_ID = /^\d{1,18}$/;

type Item = { expense_id: string; payment_id: null } | { expense_id: null; payment_id: string };
type Deleted = { deleted_at: string | null } | null;
type DeletionEntry = Item & { created_at: string; expenses: Deleted; payments: Deleted };

/** What the item is called in the activity log, deleted or not, and the values that's based on. Null if the group doesn't have it. */
async function describe(item: Item, { group }: Viewer): Promise<{ what: string; seen: object } | null> {
  const { currency } = group.settings;
  if (item.expense_id !== null) {
    const query = db().from("expenses").select("kind, description, amount_cents, original_currency, original_amount").eq("group_id", group.id).eq("id", item.expense_id);
    const seen = check(await query.maybeSingle()) as (Pick<Expense, "kind" | "description" | "amount_cents"> & OriginalColumns) | null;
    return seen && { what: describeExpense({ ...seen, original: originalOf(seen) }, currency), seen };
  }
  const query = db().from("payments").select("from_member, to_member, amount_cents").eq("group_id", group.id).eq("id", item.payment_id);
  const seen = check(await query.maybeSingle()) as Pick<Payment, "from_member" | "to_member" | "amount_cents"> | null;
  const name = (id: string) => group.members.get(id)?.name ?? "?";
  return seen && { what: `payment: ${name(seen.from_member)} → ${name(seen.to_member)} ${formatMoney(seen.amount_cents, currency)}`, seen };
}

/** Delete the item, or undo the deletion made at `deletedAt`. Returns false if there was nothing to do, see set_deleted in the database. */
async function setDeleted(item: Item, deletedAt: string | null, viewer: Viewer): Promise<boolean> {
  for (let tries = 0; tries < 3; tries++) {
    const described = await describe(item, viewer);
    if (!described) return false;
    const done = check(
      await db().rpc("set_deleted", {
        p_group_id: viewer.group.id,
        p_expense_id: item.expense_id,
        p_payment_id: item.payment_id,
        p_deleted: deletedAt === null,
        p_actor_name: viewer.member.name,
        p_activity_message: `${deletedAt === null ? "Deleted" : "Restored"} ${described.what}`,
        p_seen: described.seen,
        p_deleted_at: deletedAt,
      }),
    ) as boolean | null;
    // Null: someone edited it since it was described.
    if (done !== null) {
      if (done) tell(item, described.seen, deletedAt === null ? "deleted" : "restored", viewer);
      return done;
    }
  }
  throw new HttpError(409, "Someone else is changing this. Try again.");
}

function tell(item: Item, seen: object, how: "deleted" | "restored", viewer: Viewer) {
  if (item.expense_id !== null) expenseTouched(viewer, item.expense_id, how);
  else paymentTouched(viewer, item.payment_id, seen as Pick<Payment, "from_member" | "to_member" | "amount_cents">, how);
}

export async function deleteExpense(id: string, viewer: Viewer) {
  if (!isUuid(id) || !(await setDeleted({ expense_id: id, payment_id: null }, null, viewer))) throw new HttpError(404, "Expense not found.");
}

export async function deletePayment(id: string, viewer: Viewer) {
  if (!isUuid(id) || !(await setDeleted({ expense_id: null, payment_id: id }, null, viewer))) throw new HttpError(404, "Payment not found.");
}

const PAGE = 100;

/** What was deleted from the group and still is, the latest first. One page of it, after the entry with the id `before` if that's given. */
export async function loadDeleted(before: string | null, { group }: Viewer): Promise<DeletedItems> {
  if (before !== null && !ACTIVITY_ID.test(before)) throw new HttpError(400, "This list can't be continued. Open it again.");
  const rows = check(await db().rpc("deleted_items", { p_group_id: group.id, p_before: before, p_limit: PAGE })) as Omit<Activity, "can_restore">[];
  return { items: rows.map((a) => ({ ...a, can_restore: true })), next: rows.length === PAGE ? rows[PAGE - 1].id : null };
}

/** Undo the deletion an activity entry is about. Nothing happens if that's already done, for example after pressing twice. */
export async function restoreFrom(activityId: string, viewer: Viewer) {
  const entry = ACTIVITY_ID.test(activityId)
    ? (check(
        await db()
          .from("activity")
          .select("expense_id, payment_id, created_at, expenses(deleted_at), payments(deleted_at)")
          .eq("group_id", viewer.group.id)
          .eq("id", activityId)
          .in("kind", ["expense_deleted", "payment_deleted"])
          .maybeSingle(),
      ) as unknown as DeletionEntry | null)
    : null;
  if (!entry) throw new HttpError(404, "There's nothing to restore here.");
  const item = entry.expenses ?? entry.payments;
  if (!item) throw new HttpError(409, "This was deleted before deleted items were kept, so it can't be restored.");
  if (item.deleted_at && item.deleted_at !== entry.created_at)
    throw new HttpError(409, "This was restored and deleted again since then. Use the newest entry about it to restore it.");
  return { restored: await setDeleted(entry, entry.created_at, viewer) };
}
