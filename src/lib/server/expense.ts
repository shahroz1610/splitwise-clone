import "server-only";
import { createHash } from "node:crypto";
import { billTotal, splitBill } from "../bill";
import { GENERAL } from "../categories";
import { amountToInput, convert, convertBill, convertParts, decimalsOf, formatOriginal, originalError } from "../currency";
import { formatDay } from "../dates";
import { formatMoney } from "../money";
import { joinNames } from "../names";
import { computeSplits, payersError } from "../splits";
import { oneLine } from "../text";
import type { Bill, Expense, ExpenseKind, ExpensePayer, ExpenseSplit, Member, Original, SavedBill, SplitType } from "../types";
import { accountKey, type Viewer } from "./auth";
import { isCategoryId } from "./category";
import { cents, check, date, HttpError, str } from "./http";
import { timed } from "./http-timing";
import { expenseSaved, peopleOnExpense } from "./notify";
import { canBeFrom } from "./rates";
import { isUuid } from "./rows";
import { changedSince, howItIs, readSeen, unseen } from "./seen";
import { loadCategories } from "./state";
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

/** What an expense was paid in, from a request body, if that isn't the group's currency `own`. */
function readOriginal(value: unknown, own: string): Original | null {
  if (value == null) return null;
  const { currency, to, amount, rate, rate_date } = value as Record<string, unknown>;
  if (to !== own) throw currencyChanged(own);
  const original = {
    currency: String(currency ?? ""),
    amount: typeof amount === "number" ? amount : NaN,
    rate: typeof rate === "string" ? rate : "",
    rate_date: rate_date == null ? null : date(rate_date, "Day of the exchange rate"),
  };
  const wrong = originalError(original, own);
  if (wrong) throw new HttpError(400, wrong);
  if (original.rate_date && !canBeFrom(original.rate_date)) throw new HttpError(400, "The exchange rate can't be from that day.");
  return original;
}

const currencyChanged = (now?: string) =>
  new HttpError(409, `The group's currency was changed${now ? ` to ${now}` : ""} since you opened this, so the exchange rate no longer fits. Open it again.`);

const amountsChanged = (now?: string) =>
  new HttpError(409, `The group's currency was changed${now ? ` to ${now}` : ""} since you entered this. Check the amounts, then save it again.`, { code: "currency_changed" });

/** What describeExpense needs of what an expense was paid in, as it's in the database. */
export type OriginalColumns = { original_currency: string | null; original_amount: number | null };
export const originalOf = (row: OriginalColumns) => (row.original_currency === null ? null : { currency: row.original_currency, amount: Number(row.original_amount) });

/** For the activity log, like "“Dinner” — €30.00", "“Dinner” — ₹2,726.10 (THB 1,000.00)" or "money back “Deposit” — €500.00". */
export function describeExpense(
  { kind, description, amount_cents, original }: Pick<Expense, "kind" | "description" | "amount_cents"> & { original?: Pick<Original, "currency" | "amount"> | null },
  currency: string,
) {
  return `${kind === "income" ? "money back " : ""}“${description}” — ${formatMoney(amount_cents, currency)}${original ? ` (${formatOriginal(original)})` : ""}`;
}

/**
 * Validate what an expense and one that repeats have in common, and compute the shares. If it was paid in another currency than the group's `own`, what was
 * entered in that one is checked first, and then everything is converted to add up to the converted total.
 */
export function readExpense(body: Record<string, unknown>, members: Map<string, Member>, own: string) {
  const kind = body.kind as ExpenseKind;
  if (kind !== "expense" && kind !== "income") throw new HttpError(400, "Choose between an expense and money back.");
  const description = str(body.description, "Description", { max: 120 });
  const amount = cents(body.amount_cents, "Amount");
  const original = readOriginal(body.original, own);
  if (original && convert(original, own) !== amount)
    throw new HttpError(400, `At that exchange rate ${formatOriginal(original)} is ${formatMoney(convert(original, own), own)}, not ${formatMoney(amount, own)}.`);
  /** What everything that was entered has to add up to, and how many decimals that has. */
  const [entered, decimals] = original ? [original.amount, decimalsOf(original.currency)] : [amount, 2];
  let payers = readPayers(body.payers);
  // save_expense falls back to General too, for categories this group doesn't have (any more).
  const category = isCategoryId(body.category) ? body.category : GENERAL;
  const splitType = body.split_type as SplitType;
  if (!SPLIT_TYPES.includes(splitType)) throw new HttpError(400, "Choose how to split the expense.");
  if (splitType === "itemized" && kind === "income") throw new HttpError(400, "Money back can't be split by item.");
  const notes = str(body.notes, "Notes", { max: 1000, optional: true, lines: true }) || null;

  let bill = splitType === "itemized" ? readBill(body.bill) : null;
  const entries = bill ? bill.items.flatMap((i) => i.member_ids).map((member_id) => ({ member_id, value: 0 })) : readEntries(body.entries);

  for (const mid of [...payers, ...entries].map((x) => x.member_id)) {
    if (!members.has(mid)) throw new HttpError(400, "One of the selected people no longer exists.");
  }

  const wrong = payersError(kind, entered, payers, decimals);
  if (wrong) throw new HttpError(400, wrong);
  const split = bill ? splitBill(bill, amount) : splitType === "exact" ? computeSplits(entered, splitType, entries, decimals) : computeSplits(amount, splitType, entries);
  if (!split.ok) throw new HttpError(400, split.error);
  const text = (n: number) => (original ? amountToInput(n, original.currency) : (n / 100).toFixed(2));
  if (bill && billTotal(bill) !== entered) throw new HttpError(400, `The items, tax, tip and discount come to ${text(billTotal(bill))}, but the amount is ${text(entered)}.`);
  let shares: ExpenseSplit[] = split.shares;
  if (original) {
    const paid = convertParts(amount, payers, (p) => p.paid_cents);
    if (paid.includes(0)) throw new HttpError(400, `What ${members.get(payers[paid.indexOf(0)].member_id)!.name} paid comes to nothing in ${own}. Leave them out.`);
    payers = payers.map((p, i) => ({ member_id: p.member_id, paid_cents: paid[i], original_amount: p.paid_cents }));
    if (splitType === "exact") {
      const converted = convertParts(amount, shares, (s) => s.share_cents);
      shares = shares.map((s, i) => ({ member_id: s.member_id, share_cents: converted[i], input_value: converted[i] / 100, original_amount: s.share_cents }));
    }
    if (bill) {
      const converted = convertBill(bill, original.amount, amount);
      if (!converted) throw new HttpError(400, "At that rate an amount on the bill is too large.");
      bill = withOriginals(converted, bill);
    }
  }
  return { kind, description, amount, original, payers, category, splitType, notes, shares, bill };
}

/** A converted bill together with the amounts that are on the real one, as save_expense takes it. */
const withOriginals = (converted: Bill, original: Bill): Bill =>
  ({
    ...converted,
    items: converted.items.map((item, i) => ({ ...item, original_amount: original.items[i].amount_cents })),
    original_tax_amount: original.tax_cents,
    original_tip_amount: original.tip_cents,
    original_discount_amount: original.discount_cents,
  }) as Bill;

/** Which picks a form was filled in from, and for which version of the expense. */
function readPicksUsed(v: unknown) {
  const { version, updated_at } = v as Record<string, unknown>;
  const isRight = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);
  if (!isRight(version, /^[0-9a-f]{32}$/) || !isRight(updated_at, /^[0-9T:.+-]{19,40}$/)) throw new HttpError(400, "Open the picks again.");
  return { version, updated_at };
}

/** What says that an expense was entered on a device, so that it's only saved once, however often it's sent. */
interface Sent {
  id: string;
  /** Who sent it and what's in it, as a hash. */
  contents: string;
  /** What the group counted in when it was entered. */
  currency: string;
  /** Whether it's sent by itself, some time after it was entered. */
  waited: boolean;
}

/** With the keys in order, so that the same is always the same text. */
const inOrder = (value: unknown): string =>
  JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/** Null for what's sent by an app version from before there was this. */
function readSent({ sent, ...expense }: Record<string, unknown>, { user }: Viewer): Sent | null {
  if (sent == null) return null;
  const { id, account, currency, waited } = sent as Record<string, unknown>;
  if (!isUuid(id) || typeof currency !== "string") throw new HttpError(400, "Reload the page, then add this again.");
  // Someone else signed in, in another tab. This isn't theirs.
  if (account !== accountKey(user)) throw new HttpError(409, "Someone else is signed in now. Sign in again with the account you added this with.", { code: "other_account" });
  return {
    id,
    contents: createHash("sha256")
      .update(inOrder([user.id, expense]))
      .digest("hex"),
    currency,
    waited: waited === true,
  };
}

type Added = { id: string; added: true } | { id: string; added: false; same: boolean; deleted: boolean; updated_at: string };

/** The answer for one that the group has already. It's the same as the first time, unless something else was in it. */
function answerAgain({ id, same, deleted, updated_at }: Extract<Added, { added: false }>) {
  if (same) return { id };
  throw new HttpError(
    409,
    deleted
      ? "An earlier try to send this was saved, with something else in it, and has been deleted since."
      : "An earlier try to send this was saved after all, but with something else in it.",
    { code: "already_added", id: deleted ? null : id, seen: updated_at },
  );
}

/** Nobody looked at the group again since this was entered, so it's only saved if it still fits. */
async function checkStillFits(body: Record<string, unknown>, { payers, shares, category }: ReturnType<typeof readExpense>, { group }: Viewer) {
  const gone = [...group.members.values()].filter((m) => m.archived && [...payers, ...shares].some((x) => x.member_id === m.id)).map((m) => m.name);
  if (gone.length) throw new HttpError(409, `${joinNames(gone)} ${gone.length === 1 ? "is" : "are"} no longer in the group.`);
  if (category !== body.category || !(await loadCategories(group.id)).some((c) => c.id === category)) throw new HttpError(409, "The category was removed. Choose another one.");
}

/** Validate an expense payload, save it atomically and log the activity. One that comes a second time, as told by `sent`, is answered like the first. */
export async function saveExpense(id: string | null, body: Record<string, unknown>, viewer: Viewer) {
  const sent = id === null ? readSent(body, viewer) : null;
  try {
    return await save(id, body, viewer, sent);
  } catch (err) {
    // What stands in its way now may be newer than the first time it came.
    if (!sent || !(err instanceof HttpError) || err.details.code === "already_added") throw err;
    const query = db().from("expenses").select("id, sent_contents, deleted_at, updated_at").eq("group_id", viewer.group.id).eq("sent_id", sent.id);
    const found = check(await query.maybeSingle()) as { id: string; sent_contents: string; deleted_at: string | null; updated_at: string } | null;
    if (!found) throw err;
    return answerAgain({ id: found.id, added: false, same: found.sent_contents === sent.contents, deleted: found.deleted_at !== null, updated_at: found.updated_at });
  }
}

async function save(id: string | null, body: Record<string, unknown>, viewer: Viewer, sent: Sent | null) {
  const { group, member } = viewer;
  if (id !== null && !isUuid(id)) throw new HttpError(404, "Expense not found.");
  const { members, settings } = group;
  if (sent && sent.currency !== settings.currency) throw amountsChanged(settings.currency);
  const expense = readExpense(body, members, settings.currency);
  const { kind, description, amount, payers, category, splitType, notes, shares, bill, original } = expense;
  const expenseDate = date(body.expense_date, "Date");
  if (sent?.waited) await checkStillFits(body, expense, viewer);
  const before = id === null ? null : await peopleOnExpense(group.id, id);

  // It comes later than it was entered, so the day of the entry says nothing about it.
  const dated = sent?.waited ? `, for ${formatDay(expenseDate)}` : "";
  const args = {
    p_group_id: group.id,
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
    p_activity_message: `${id ? "Updated" : "Added"} ${describeExpense({ kind, description, amount_cents: amount, original }, settings.currency)} ${kind === "income" ? "received" : "paid"} by ${joinNames(payers.map((p) => members.get(p.member_id)!.name))}${dated}`,
    p_actor_name: member.name,
    p_activity_amount_cents: amount,
    p_bill: bill,
    p_original: original && { ...original, to: settings.currency },
  };
  // Filled in from what people picked through a link, which that ends.
  const picks = id === null || body.picks == null ? null : readPicksUsed(body.picks);
  const result = await timed(
    "save_expense rpc",
    sent
      ? db().rpc("add_expense", { p_sent_id: sent.id, p_sent_contents: sent.contents, p_currency: sent.currency, ...args })
      : picks
        ? db().rpc("save_picked_expense", { p_picks_version: picks.version, p_updated_at: picks.updated_at, p_id: id, ...args })
        : db().rpc("save_expense", { p_id: id, p_seen: id && readSeen(body), ...args }),
  );
  // See lock_currency in the database.
  if (result.error?.code === "RATE1") throw sent ? amountsChanged() : currencyChanged();
  if (result.error?.message.includes("not found")) throw new HttpError(404, "Expense not found.");
  const now = unseen<Pick<Expense, "kind" | "description" | "amount_cents">>(result.error);
  type Described = Pick<Expense, "kind" | "description" | "amount_cents">;
  const how = (now: Described) =>
    howItIs(describeExpense(now, settings.currency), describeExpense({ kind, description, amount_cents: amount }, settings.currency), "who paid, the split, the date or the notes");
  if (now) throw changedSince(how(now), now.updated_at);
  const answer = check(result) as string | { id: string } | Added | { picks_version: string | null; updated_at: string };
  if (typeof answer === "object" && "picks_version" in answer) {
    const why: string[] = [];
    if (answer.updated_at !== picks?.updated_at) {
      // It can be newer than what the answer is about. Then the next try is refused again.
      const query = db().from("expenses").select("kind, description, amount_cents").eq("group_id", group.id).eq("id", id).is("deleted_at", null);
      const other = check(await query.maybeSingle()) as Described | null;
      if (!other) throw new HttpError(404, "Expense not found.");
      why.push(`This expense was changed since you opened it. ${how(other)}`);
    }
    if (!answer.picks_version) why.push("The link was turned off or its picks were used since you opened this.");
    else if (answer.picks_version !== picks?.version) why.push("Someone changed what they picked since you opened this.");
    throw new HttpError(409, `${why.join(" ")} Save again to go on with what's here, or close this to start over.`, { code: "picks_changed", ...answer });
  }
  if (typeof answer === "object" && "added" in answer && !answer.added) return answerAgain(answer);
  const saved = typeof answer === "object" ? answer.id : answer;
  expenseSaved(viewer, saved, { kind, description, amount_cents: amount, original, payers, splits: shares }, before, dated);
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
