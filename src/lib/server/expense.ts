import "server-only";
import { GENERAL } from "../categories";
import { formatMoney } from "../money";
import { joinNames } from "../names";
import { computeSplits, payersError } from "../splits";
import type { Expense, ExpenseKind, ExpensePayer, Member, SplitType } from "../types";
import type { Viewer } from "./auth";
import { isCategoryId } from "./category";
import { cents, check, date, HttpError, str } from "./http";
import { timed } from "./http-timing";
import { expenseSaved, peopleOnExpense } from "./notify";
import { isUuid } from "./rows";
import { db } from "./supabase";

const SPLIT_TYPES: SplitType[] = ["equal", "exact", "percent", "shares"];

/** Who an expense is split with, from a request body. computeSplits checks the values. */
export function readEntries(entries: unknown) {
  if (!Array.isArray(entries)) throw new HttpError(400, "Choose who the expense is split with.");
  return entries.map((e: { member_id?: unknown; value?: unknown } | null) => ({
    member_id: String(e?.member_id ?? ""),
    value: Number(e?.value ?? 0),
  }));
}

/** Who paid, and how much each. payersError checks the amounts. */
function readPayers(payers: unknown): ExpensePayer[] {
  if (!Array.isArray(payers)) throw new HttpError(400, "Choose who paid.");
  return payers.map((p: { member_id?: unknown; paid_cents?: unknown } | null) => ({ member_id: String(p?.member_id ?? ""), paid_cents: Number(p?.paid_cents) }));
}

/** For the activity log, like "“Dinner” — €30.00" or "money back “Deposit” — €500.00". */
export function describeExpense({ kind, description, amount_cents }: Pick<Expense, "kind" | "description" | "amount_cents">, currency: string) {
  return `${kind === "income" ? "money back " : ""}“${description}” — ${formatMoney(amount_cents, currency)}`;
}

/** Validate what an expense and one that repeats have in common, and compute the shares. */
export function readExpense(body: Record<string, unknown>, members: Map<string, Member>) {
  const kind = body.kind as ExpenseKind;
  if (kind !== "expense" && kind !== "income") throw new HttpError(400, "Choose between an expense and money back.");
  const description = str(body.description, "Description", { max: 120 });
  const amount = cents(body.amount_cents, "Amount");
  const payers = readPayers(body.payers);
  // save_expense falls back to General too, for categories this group doesn't have (any more).
  const category = isCategoryId(body.category) ? body.category : GENERAL;
  const splitType = body.split_type as SplitType;
  if (!SPLIT_TYPES.includes(splitType)) throw new HttpError(400, "Choose how to split the expense.");
  const notes = str(body.notes, "Notes", { max: 1000, optional: true }) || null;

  const entries = readEntries(body.entries);

  for (const mid of [...payers, ...entries].map((x) => x.member_id)) {
    if (!members.has(mid)) throw new HttpError(400, "One of the selected people no longer exists.");
  }

  const wrong = payersError(kind, amount, payers);
  if (wrong) throw new HttpError(400, wrong);
  const split = computeSplits(amount, splitType, entries);
  if (!split.ok) throw new HttpError(400, split.error);
  return { kind, description, amount, payers, category, splitType, notes, shares: split.shares };
}

/** Validate an expense payload, save it atomically and log the activity. */
export async function saveExpense(id: string | null, body: Record<string, unknown>, viewer: Viewer) {
  const { group, member } = viewer;
  if (id !== null && !isUuid(id)) throw new HttpError(404, "Expense not found.");
  const { members, settings } = group;
  const { kind, description, amount, payers, category, splitType, notes, shares } = readExpense(body, members);
  const expenseDate = date(body.expense_date, "Date");
  const before = id === null ? null : await peopleOnExpense(group.id, id);

  const result = await timed(
    "save_expense rpc",
    db().rpc("save_expense", {
      p_group_id: group.id,
      p_id: id,
      p_kind: kind,
      p_description: description,
      p_amount_cents: amount,
      p_payers: payers,
      p_category: category,
      p_split_type: splitType,
      p_expense_date: expenseDate,
      p_notes: notes,
      p_splits: shares,
      p_activity_kind: id ? "expense_updated" : "expense_added",
      p_activity_message: `${id ? "Updated" : "Added"} ${describeExpense({ kind, description, amount_cents: amount }, settings.currency)} ${kind === "income" ? "received" : "paid"} by ${joinNames(payers.map((p) => members.get(p.member_id)!.name))}`,
      p_actor_name: member.name,
      p_activity_amount_cents: amount,
    }),
  );
  if (result.error?.message.includes("not found")) throw new HttpError(404, "Expense not found.");
  const saved = check(result) as string;
  expenseSaved(viewer, saved, { kind, description, amount_cents: amount, payers, splits: shares }, before);
  return { id: saved };
}

/** Make sure the group has this expense, and that it isn't deleted. */
export async function requireExpense(id: string, { group }: Viewer) {
  const found = isUuid(id) && check(await db().from("expenses").select("id").eq("group_id", group.id).eq("id", id).is("deleted_at", null).maybeSingle());
  if (!found) throw new HttpError(404, "Expense not found.");
}
