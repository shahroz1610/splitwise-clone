import "server-only";
import { GENERAL } from "../categories";
import { formatMoney } from "../money";
import { joinNames } from "../names";
import { computeSplits, payersError } from "../splits";
import type { Expense, ExpenseKind, ExpensePayer, SplitType } from "../types";
import type { Viewer } from "./auth";
import { isCategoryId } from "./category";
import { cents, check, date, HttpError, logActivity, str } from "./http";
import { timed } from "./http-timing";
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

/** For the activity log, like "Added “Dinner” — €30.00" or "Added money back “Deposit” — €500.00". */
function logMessage(verb: string, { kind, description, amount_cents }: Pick<Expense, "kind" | "description" | "amount_cents">, currency: string) {
  return `${verb} ${kind === "income" ? "money back " : ""}“${description}” — ${formatMoney(amount_cents, currency)}`;
}

/** Validate an expense payload, compute shares, save it atomically and log the activity. */
export async function saveExpense(id: string | null, body: Record<string, unknown>, { group, member }: Viewer) {
  if (id !== null && !isUuid(id)) throw new HttpError(404, "Expense not found.");
  const kind = body.kind as ExpenseKind;
  if (kind !== "expense" && kind !== "income") throw new HttpError(400, "Choose between an expense and money back.");
  const description = str(body.description, "Description", { max: 120 });
  const amount = cents(body.amount_cents, "Amount");
  const payers = readPayers(body.payers);
  // save_expense falls back to General too, for categories this group doesn't have (any more).
  const category = isCategoryId(body.category) ? body.category : GENERAL;
  const splitType = body.split_type as SplitType;
  if (!SPLIT_TYPES.includes(splitType)) throw new HttpError(400, "Choose how to split the expense.");
  const expenseDate = date(body.expense_date, "Date");
  const notes = str(body.notes, "Notes", { max: 1000, optional: true }) || null;

  const entries = readEntries(body.entries);

  const { members, settings } = group;
  for (const mid of [...payers, ...entries].map((x) => x.member_id)) {
    if (!members.has(mid)) throw new HttpError(400, "One of the selected people no longer exists.");
  }

  const wrong = payersError(kind, amount, payers);
  if (wrong) throw new HttpError(400, wrong);
  const split = computeSplits(amount, splitType, entries);
  if (!split.ok) throw new HttpError(400, split.error);

  const { data, error } = await timed(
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
      p_splits: split.shares,
      p_activity_kind: id ? "expense_updated" : "expense_added",
      p_activity_message: `${logMessage(id ? "Updated" : "Added", { kind, description, amount_cents: amount }, settings.currency)} ${kind === "income" ? "received" : "paid"} by ${joinNames(payers.map((p) => members.get(p.member_id)!.name))}`,
      p_actor_name: member.name,
      p_activity_amount_cents: amount,
    }),
  );
  if (error?.message.includes("not found")) throw new HttpError(404, "Expense not found.");
  if (error) throw new HttpError(500, error.message);

  return { id: data as string };
}

export async function deleteExpense(id: string, { group, member }: Viewer) {
  if (!isUuid(id)) throw new HttpError(404, "Expense not found.");
  const row = check(await db().from("expenses").delete().eq("group_id", group.id).eq("id", id).select("kind, description, amount_cents").maybeSingle()) as Pick<
    Expense,
    "kind" | "description" | "amount_cents"
  > | null;
  if (!row) throw new HttpError(404, "Expense not found.");
  await logActivity(group.id, member.name, {
    kind: "expense_deleted",
    message: logMessage("Deleted", row, group.settings.currency),
    amount_cents: row.amount_cents,
  });
}
