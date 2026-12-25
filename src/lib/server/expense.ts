import "server-only";
import { billTotal, splitBill } from "../bill";
import { GENERAL } from "../categories";
import { formatMoney } from "../money";
import { joinNames } from "../names";
import { computeSplits, payersError } from "../splits";
import { oneLine } from "../text";
import type { Bill, Expense, ExpenseKind, ExpensePayer, Member, SavedBill, SplitType } from "../types";
import type { Viewer } from "./auth";
import { isCategoryId } from "./category";
import { cents, check, date, HttpError, str } from "./http";
import { timed } from "./http-timing";
import { expenseSaved, peopleOnExpense } from "./notify";
import { isUuid } from "./rows";
import { db } from "./supabase";

const SPLIT_TYPES: SplitType[] = ["equal", "exact", "percent", "shares", "itemized"];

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

/** An amount as it was sent. What isn't a number is NaN, which billError reports, rather than 0. */
const sentCents = (value: unknown) => (typeof value === "number" ? value : NaN);

/** The items of an expense, from a request body. billError checks the values. */
function readBill(body: unknown): Bill {
  const { items, tax_cents, tip_cents, discount_cents } = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(items)) throw new HttpError(400, "Add at least one item.");
  const ids = items.map((i) => i?.id).filter(isUuid);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "An item appears twice.");
  return {
    items: items.map((i: { id?: unknown; name?: unknown; amount_cents?: unknown; member_ids?: unknown } | null) => ({
      id: isUuid(i?.id) ? i.id : null,
      name: typeof i?.name === "string" ? oneLine(i.name) : "",
      amount_cents: sentCents(i?.amount_cents),
      member_ids: Array.isArray(i?.member_ids) ? i.member_ids.map(String) : [],
    })),
    tax_cents: sentCents(tax_cents ?? 0),
    tip_cents: sentCents(tip_cents ?? 0),
    discount_cents: sentCents(discount_cents ?? 0),
  };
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
  if (splitType === "itemized" && kind === "income") throw new HttpError(400, "Money back can't be split by item.");
  const notes = str(body.notes, "Notes", { max: 1000, optional: true, lines: true }) || null;

  const bill = splitType === "itemized" ? readBill(body.bill) : null;
  const entries = bill ? bill.items.flatMap((i) => i.member_ids).map((member_id) => ({ member_id, value: 0 })) : readEntries(body.entries);

  for (const mid of [...payers, ...entries].map((x) => x.member_id)) {
    if (!members.has(mid)) throw new HttpError(400, "One of the selected people no longer exists.");
  }

  const wrong = payersError(kind, amount, payers);
  if (wrong) throw new HttpError(400, wrong);
  const split = bill ? splitBill(bill) : computeSplits(amount, splitType, entries);
  if (!split.ok) throw new HttpError(400, split.error);
  if (bill && billTotal(bill) !== amount)
    throw new HttpError(400, `The items, tax, tip and discount come to ${(billTotal(bill) / 100).toFixed(2)}, but the amount is ${(amount / 100).toFixed(2)}.`);
  return { kind, description, amount, payers, category, splitType, notes, shares: split.shares, bill };
}

/** Which picks a form was filled in from, and for which version of the expense. */
function readPicksUsed(v: unknown) {
  const { version, updated_at } = v as Record<string, unknown>;
  const isRight = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);
  if (!isRight(version, /^[0-9a-f]{32}$/) || !isRight(updated_at, /^[0-9T:.+-]{19,40}$/)) throw new HttpError(400, "Open the picks again.");
  return { version, updated_at };
}

/** Validate an expense payload, save it atomically and log the activity. */
export async function saveExpense(id: string | null, body: Record<string, unknown>, viewer: Viewer) {
  const { group, member } = viewer;
  if (id !== null && !isUuid(id)) throw new HttpError(404, "Expense not found.");
  const { members, settings } = group;
  const { kind, description, amount, payers, category, splitType, notes, shares, bill } = readExpense(body, members);
  const expenseDate = date(body.expense_date, "Date");
  const before = id === null ? null : await peopleOnExpense(group.id, id);

  const args = {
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
    p_bill: bill,
  };
  // Filled in from what people picked through a link, which that ends.
  const picks = id === null || body.picks == null ? null : readPicksUsed(body.picks);
  const result = await timed(
    "save_expense rpc",
    picks ? db().rpc("save_picked_expense", { p_picks_version: picks.version, p_updated_at: picks.updated_at, ...args }) : db().rpc("save_expense", args),
  );
  if (result.error?.message.includes("not found")) throw new HttpError(404, "Expense not found.");
  const answer = check(result) as string | { id: string } | { picks_version: string | null; updated_at: string };
  if (typeof answer === "object" && "picks_version" in answer) {
    const why = !answer.picks_version
      ? "The link was turned off or its picks were used since you opened this."
      : answer.updated_at !== picks?.updated_at
        ? "Someone changed this expense since you opened it."
        : "Someone changed what they picked since you opened this.";
    throw new HttpError(409, `${why} Save again to go on with what's here, or close this to start over.`, { code: "picks_changed", ...answer });
  }
  const saved = typeof answer === "object" ? answer.id : answer;
  expenseSaved(viewer, saved, { kind, description, amount_cents: amount, payers, splits: shares }, before);
  return { id: saved };
}

/** Make sure the group has this expense, and that it isn't deleted. */
export async function requireExpense(id: string, { group }: Viewer) {
  const found = isUuid(id) && check(await db().from("expenses").select("id").eq("group_id", group.id).eq("id", id).is("deleted_at", null).maybeSingle());
  if (!found) throw new HttpError(404, "Expense not found.");
}

/** What an expense that's split by item is made of. No items if it's split another way (by now). */
export async function loadBill(id: string, { group }: Viewer): Promise<SavedBill> {
  const bill = isUuid(id) ? (check(await db().rpc("expense_bill", { p_group_id: group.id, p_expense_id: id })) as SavedBill | null) : null;
  if (!bill) throw new HttpError(404, "Expense not found.");
  return bill;
}
