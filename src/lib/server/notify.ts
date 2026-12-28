import "server-only";
import { after } from "next/server";
import { balanceChange } from "../balances";
import { formatMoney } from "../money";
import type { Expense, Original, Payment } from "../types";
import type { Viewer } from "./auth";
import { check } from "./check";
import { describeExpense, type OriginalColumns, originalOf } from "./expense";
import { type PushMessage, pushKeys, pushTargets, sendAll } from "./push";
import { db } from "./supabase";

type Group = { id: string; name: string; currency: string };
type Shares = Pick<Expense, "kind" | "payers" | "splits">;
type Described = Shares & Pick<Expense, "description" | "amount_cents"> & { original: Pick<Original, "currency" | "amount"> | null };
type Transfer = Pick<Payment, "from_member" | "to_member" | "amount_cents">;

const groupOf = ({ group }: Viewer): Group => ({ id: group.id, name: group.settings.group_name, currency: group.settings.currency });

/** Everyone who paid for an expense or has a share in it. */
const peopleOn = (e: Pick<Expense, "payers" | "splits">) => [...e.payers, ...e.splits.filter((s) => s.share_cents > 0)].map((x) => x.member_id);

/** Do something once the answer is sent, so that saving stays as fast as it is. If it goes wrong, the change is still saved. */
function later(work: () => Promise<unknown>) {
  after(() => work().catch((err) => console.error("notifying failed", err)));
}

/** Tell people about something, except whoever did it. */
async function tell(group: Group, people: string[], actorId: string, text: (memberId: string) => string, link: string, tag: string) {
  const others = [...new Set(people)].filter((id) => id !== actorId);
  const targets = others.length ? await pushTargets(group.id, others) : [];
  await sendAll(targets, (id): PushMessage => ({ title: group.name, body: text(id), url: `/groups/${group.id}${link}`, tag }));
}

/** What someone's part in an expense comes to, like " You owe €10.00." */
function part(e: Shares, memberId: string, currency: string) {
  const change = balanceChange(e as Expense, memberId);
  return change === 0 ? "" : ` You ${change > 0 ? "get back" : "owe"} ${formatMoney(Math.abs(change), currency)}.`;
}

/** Who's on an expense now, to tell the ones who no longer are after it's changed. Nothing if there's nobody to tell. */
export async function peopleOnExpense(groupId: string, expenseId: string): Promise<string[]> {
  if (!pushKeys()) return [];
  const e = await loadExpense(groupId, expenseId).catch(() => null);
  return e ? peopleOn(e) : [];
}

/** An expense was added, or changed if `before` says who was on it. `dated` goes after it, and can say which day it's for. */
export function expenseSaved(viewer: Viewer, id: string, e: Described, before: string[] | null, dated = "") {
  if (!pushKeys()) return;
  const group = groupOf(viewer);
  const now = new Set(peopleOn(e));
  const what = `${viewer.member.name} ${before ? "changed" : "added"} ${describeExpense(e, group.currency)}${dated}.`;
  const text = (m: string) => what + (now.has(m) ? part(e, m, group.currency) : " You're no longer on it.");
  later(() => tell(group, [...now, ...(before ?? [])], viewer.member.id, text, `?expense=${id}`, `expense-${id}`));
}

async function loadExpense(groupId: string, id: string): Promise<(Described & Pick<Expense, "schedule_id">) | null> {
  const columns = "kind, description, amount_cents, original_currency, original_amount, schedule_id, expense_payers(member_id, paid_cents), expense_splits(member_id, share_cents)";
  const row = check(await db().from("expenses").select(columns).eq("group_id", groupId).eq("id", id).maybeSingle()) as unknown as
    | (Omit<Described, "payers" | "splits" | "original"> &
        OriginalColumns &
        Pick<Expense, "schedule_id"> & { expense_payers: Expense["payers"]; expense_splits: Expense["splits"] })
    | null;
  if (!row) return null;
  const { expense_payers: payers, expense_splits: splits, ...rest } = row;
  return { ...rest, original: originalOf(rest), payers, splits };
}

/** An expense was commented on, deleted or restored. */
export function expenseTouched(viewer: Viewer, id: string, how: "commented on" | "deleted" | "restored") {
  if (!pushKeys()) return;
  later(async () => {
    const group = groupOf(viewer);
    const e = await loadExpense(group.id, id);
    if (!e) return;
    // Not what the comment says: this can be on a locked screen.
    const what = how === "commented on" ? `commented on “${e.description}”.` : `${how} ${describeExpense(e, group.currency)}.`;
    const text = (m: string) => `${viewer.member.name} ${what}${how === "restored" ? part(e, m, group.currency) : ""}`;
    const link = how === "deleted" ? "#activity" : `?expense=${id}`;
    await tell(group, peopleOn(e), viewer.member.id, text, link, `${how === "commented on" ? "comment" : "expense"}-${id}`);
  });
}

/** Who was on a payment before it's changed. */
export async function peopleOnPayment(groupId: string, id: string): Promise<string[]> {
  if (!pushKeys()) return [];
  const { data } = await db().from("payments").select("from_member, to_member").eq("group_id", groupId).eq("id", id).maybeSingle();
  const row = data as Transfer | null;
  return row ? [row.from_member, row.to_member] : [];
}

/** A payment was recorded, changed, deleted or restored. */
export function paymentTouched(viewer: Viewer, id: string, p: Transfer, how: "recorded" | "changed" | "deleted" | "restored", before: string[] = []) {
  if (!pushKeys()) return;
  const group = groupOf(viewer);
  const name = (m: string, me: string) => (m === me ? "you" : (viewer.group.members.get(m)?.name ?? "someone"));
  const money = formatMoney(p.amount_cents, group.currency);
  const text = (m: string) => `${viewer.member.name} ${how} a payment: ${name(p.from_member, m)} paid ${name(p.to_member, m)} ${money}.`;
  later(() => tell(group, [p.from_member, p.to_member, ...before], viewer.member.id, text, how === "deleted" ? "#activity" : "", `payment-${id}`));
}

/** Someone picked what they had, the first time that happened through a link. Only whoever made it is told. Nobody was signed in, so it doesn't say who did it. */
export function picksStarted(groupId: string, expenseId: string, madeBy: string | null, pickedFor: string) {
  if (!madeBy || !pushKeys()) return;
  later(async () => {
    const [row, e] = await Promise.all([db().from("groups").select("name, currency").eq("id", groupId).single(), loadExpense(groupId, expenseId)]);
    if (!e) return;
    const group = { id: groupId, ...(check(row) as { name: string; currency: string }) };
    await tell(group, [madeBy], "", () => `The first picks for “${e.description}” are in, for ${pickedFor}.`, `?expense=${expenseId}`, `picks-${expenseId}`);
  });
}

/**
 * Expenses were made by schedules. Nobody did it, so everyone on them is told, once if there are several. Only what comes from a schedule
 * someone `added` just now is their doing, so they aren't told about that.
 */
export function expensesRepeated(groupId: string, ids: string[], added?: { id: string; by: string }) {
  if (ids.length === 0 || !pushKeys()) return;
  later(async () => {
    const row = check(await db().from("groups").select("name, currency").eq("id", groupId).single()) as { name: string; currency: string };
    const group = { id: groupId, ...row };
    const mine = new Map<string, { id: string; e: Described }[]>();
    for (const id of ids) {
      const e = await loadExpense(groupId, id);
      if (!e) continue;
      for (const m of new Set(peopleOn(e))) if (e.schedule_id !== added?.id || m !== added?.by) mine.set(m, [...(mine.get(m) ?? []), { id, e }]);
    }
    const targets = await pushTargets(groupId, [...mine.keys()]);
    await sendAll(targets, (m) => {
      const list = mine.get(m)!;
      const [{ id, e }] = list;
      return list.length === 1
        ? {
            title: group.name,
            body: `Added as it repeats: ${describeExpense(e, group.currency)}.${part(e, m, group.currency)}`,
            url: `/groups/${groupId}?expense=${id}`,
            tag: `expense-${id}`,
          }
        : { title: group.name, body: `${list.length} expenses that repeat were added.`, url: `/groups/${groupId}`, tag: `repeated-${groupId}` };
    });
  });
}
