import "server-only";
import type { Activity, Category, Expense, ExpensePayer, ExpenseSplit, GroupState, Payment } from "../types";
import { accountKey, publicAccount, type Viewer } from "./auth";
import { check } from "./check";
import { pushKeys } from "./push";
import { allGroupRows, compare } from "./rows";
import { scanKey } from "./scan";
import { catchUp, loadSchedules } from "./schedule";
import { db } from "./supabase";

type Deleted = { deleted_at: string | null } | null;
type ActivityRow = Omit<Activity, "can_restore"> & { expenses: Deleted; payments: Deleted };
type Parts = { original_amount: number | null };
type ExpenseRow = Omit<Expense, "payers" | "splits" | "original"> & {
  original_currency: string | null;
  original_amount: number | null;
  rate: string | null;
  rate_date: string | null;
  expense_payers: (Pick<ExpensePayer, "member_id" | "paid_cents"> & Parts)[];
  expense_splits: (Pick<ExpenseSplit, "member_id" | "share_cents" | "input_value"> & Parts)[];
};
type PaymentRow = Omit<Payment, "parts" | "deleted_parts"> & {
  payment_parts: { expense_id: string; amount_cents: number; expenses: Pick<Expense, "description" | "expense_date" | "created_at"> & { deleted_at: string | null } }[];
};

// The rate as text: a number in JSON isn't exact.
const EXPENSE_COLUMNS =
  "id, kind, description, amount_cents, category, split_type, expense_date, notes, created_at, updated_at, schedule_id, original_currency, original_amount, rate::text, rate_date, expense_payers(member_id, paid_cents, original_amount), expense_splits(member_id, share_cents, input_value, original_amount)";
const PAYMENT_COLUMNS =
  "id, from_member, to_member, amount_cents, payment_date, note, created_at, updated_at, payment_parts(expense_id, amount_cents, expenses(description, expense_date, created_at, deleted_at))";

/** Only there for an expense in another currency. */
const entered = ({ original_amount }: Parts) => (original_amount == null ? {} : { original_amount: Number(original_amount) });

/** All expenses and payments of a group, newest first, without the deleted ones. */
export async function loadLedger(groupId: string): Promise<{ expenses: Expense[]; payments: Payment[] }> {
  const [expenses, payments] = await Promise.all([allGroupRows<ExpenseRow>("expenses", EXPENSE_COLUMNS, groupId), allGroupRows<PaymentRow>("payments", PAYMENT_COLUMNS, groupId)]);
  return {
    expenses: expenses
      .map(({ expense_payers, expense_splits, original_currency, original_amount, rate, rate_date, ...e }) => ({
        ...e,
        amount_cents: Number(e.amount_cents),
        ...(original_currency !== null && { original: { currency: original_currency, amount: Number(original_amount), rate: rate!, rate_date } }),
        payers: expense_payers
          .map((p) => ({ member_id: p.member_id, paid_cents: Number(p.paid_cents), ...entered(p) }))
          .sort((a, b) => b.paid_cents - a.paid_cents || compare(a.member_id, b.member_id)),
        splits: expense_splits.map((s) => ({
          member_id: s.member_id,
          share_cents: Number(s.share_cents),
          input_value: s.input_value == null ? null : Number(s.input_value),
          ...entered(s),
        })),
      }))
      .sort((a, b) => compare(b.expense_date, a.expense_date) || compare(b.created_at, a.created_at) || compare(b.id, a.id)),
    payments: payments
      .map(({ payment_parts, ...p }) => {
        // Oldest expense first.
        const parts = payment_parts.sort(
          (a, b) => compare(a.expenses.expense_date, b.expenses.expense_date) || compare(a.expenses.created_at, b.expenses.created_at) || compare(a.expense_id, b.expense_id),
        );
        return {
          ...p,
          amount_cents: Number(p.amount_cents),
          parts: parts.filter((x) => !x.expenses.deleted_at).map((x) => ({ expense_id: x.expense_id, amount_cents: Number(x.amount_cents) })),
          deleted_parts: parts.filter((x) => x.expenses.deleted_at).map((x) => ({ description: x.expenses.description, amount_cents: Number(x.amount_cents) })),
        };
      })
      .sort((a, b) => compare(b.payment_date, a.payment_date) || compare(b.created_at, a.created_at) || compare(b.id, a.id)),
  };
}

/** The group's categories, in the order they're listed. */
export async function loadCategories(groupId: string): Promise<Category[]> {
  return check(await db().from("categories").select("id, label, icon, color").eq("group_id", groupId).order("position").order("id")) ?? [];
}

/** Everything the group screen shows. The viewer already carries the group's settings and members. */
export async function loadState(viewer: Viewer): Promise<GroupState> {
  const { user, member, group } = viewer;
  await catchUp(viewer);
  const [ledger, categories, schedules, withHistory, commentCounts, photos, activity] = await Promise.all([
    loadLedger(group.id),
    loadCategories(group.id),
    loadSchedules(group.id),
    db().rpc("members_with_history", { p_group_id: group.id }),
    db().rpc("comment_counts", { p_group_id: group.id }),
    db().rpc("receipt_photo_ids", { p_group_id: group.id }),
    db()
      .from("activity")
      .select("id, kind, message, actor_name, amount_cents, created_at, expenses(deleted_at), payments(deleted_at)")
      .eq("group_id", group.id)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(200),
  ]);
  const order = new Map([...group.members.keys()].map((id, i) => [id, i]));
  return {
    settings: group.settings,
    default_split: group.defaultSplit,
    members: [...group.members.values()],
    // The database gives them in any order, and the same state should look the same.
    with_history: (check(withHistory) as string[]).toSorted(),
    categories,
    schedules,
    payments: ledger.payments,
    // The database gives the shares in any order, and not always the same one.
    expenses: ledger.expenses.map((e) => ({ ...e, splits: e.splits.sort((a, b) => order.get(a.member_id)! - order.get(b.member_id)!) })),
    comment_counts: check(commentCounts) as Record<string, number>,
    photos: check(photos) as Record<string, string[]>,
    activity: ((check(activity) ?? []) as unknown as ActivityRow[]).map(({ expenses, payments, ...a }) => ({
      ...a,
      // Only the entry about the latest deletion. An older one may describe something that has been edited since.
      can_restore: a.kind.endsWith("_deleted") && (expenses ?? payments)?.deleted_at === a.created_at,
      amount_cents: a.amount_cents == null ? null : Number(a.amount_cents),
    })),
    viewer: { member_id: member.id, account: accountKey(user), notifications: viewer.notifications, push: pushKeys() !== null, scan: scanKey() !== null, ...publicAccount(user) },
  };
}
