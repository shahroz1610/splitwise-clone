import type { Expense, GroupSummary, Payment } from "./types";

/** A single "from owes to" edge, in cents. */
export interface Debt {
  from: string;
  to: string;
  amount: number;
}

/**
 * An amount of an expense the way it counts. Income is an expense the other way round: whoever received it owes the others their
 * shares. The only place in the code that decides it.
 */
export function signed(e: Pick<Expense, "kind">, cents: number): number {
  return e.kind === "income" ? -cents : cents;
}

export interface MemberStats {
  /** Positive: the group owes this person. Negative: this person owes the group. */
  net: number;
  /** Total this person paid for expenses, less what they received as income. */
  paid: number;
  /** Total of this person's shares across expenses, less their shares of income. */
  share: number;
  /** Settle-up payments sent and received. */
  sent: number;
  received: number;
}

export function memberStats(memberIds: string[], expenses: Expense[], payments: Payment[]): Map<string, MemberStats> {
  const stats = new Map<string, MemberStats>();
  const get = (id: string) => {
    let s = stats.get(id);
    if (!s) {
      s = { net: 0, paid: 0, share: 0, sent: 0, received: 0 };
      stats.set(id, s);
    }
    return s;
  };
  memberIds.forEach(get);

  for (const e of expenses) {
    for (const p of e.payers) {
      const m = get(p.member_id);
      m.paid += signed(e, p.paid_cents);
      m.net += signed(e, p.paid_cents);
    }
    for (const s of e.splits) {
      const m = get(s.member_id);
      m.share += signed(e, s.share_cents);
      m.net -= signed(e, s.share_cents);
    }
  }
  for (const p of payments) {
    const from = get(p.from_member);
    const to = get(p.to_member);
    from.sent += p.amount_cents;
    from.net += p.amount_cents;
    to.received += p.amount_cents;
    to.net -= p.amount_cents;
  }
  return stats;
}

/** What an expense changes in someone's balance: above zero they're owed that much for it, below zero they owe it. */
export function balanceChange(e: Expense, memberId: string): number {
  return memberStats([memberId], [e], []).get(memberId)!.net;
}

/** `share` in proportion to `part` of `whole`, in whole cents. Exact however large they are, because the database has to get the same. */
function inProportion(share: number, part: number, whole: number): number {
  if (whole === 0) return 0;
  const [two, w] = [BigInt(2), BigInt(whole)];
  return Number((two * BigInt(share) * BigInt(part) + w) / (two * w));
}

/**
 * Divide everyone's share of an expense between those who paid, in proportion to what they paid. In whole cents, and so that
 * both sides add up exactly: each person owes their share, and each payer gets what they paid.
 */
function debtsToPayers({ payers, splits }: Expense): Debt[] {
  // What each payer has yet to be assigned. A share never needs more than is left in all, nor more from a payer than they have left.
  const left = payers.map((p) => p.paid_cents);
  let total = left.reduce((a, b) => a + b, 0);
  return splits.flatMap((s) => {
    let share = s.share_cents;
    let room = total;
    total -= share;
    return payers.map((p, i) => {
      const amount = i === payers.length - 1 ? share : inProportion(share, left[i], room);
      room -= left[i];
      share -= amount;
      left[i] -= amount;
      return { from: s.member_id, to: p.member_id, amount };
    });
  });
}

/**
 * Who owes whom without simplification: every expense creates debts from its
 * participants to its payers, then debts between each pair of people are netted.
 */
export function pairwiseDebts(expenses: Expense[], payments: Payment[]): Debt[] {
  // owed[a][b] = how much a owes b (can go negative before netting).
  const owed = new Map<string, number>();
  const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  // Stored relative to the lexicographically smaller id: positive means small owes large.
  const add = (debtor: string, creditor: string, amount: number) => {
    if (debtor === creditor || amount === 0) return;
    const k = key(debtor, creditor);
    const sign = debtor < creditor ? 1 : -1;
    owed.set(k, (owed.get(k) ?? 0) + sign * amount);
  };

  for (const e of expenses) {
    for (const d of debtsToPayers(e)) add(d.from, d.to, signed(e, d.amount));
  }
  // A payment from A to B is the reverse of a debt: it reduces what A owes B.
  for (const p of payments) add(p.to_member, p.from_member, p.amount_cents);

  const debts: Debt[] = [];
  for (const [k, v] of owed) {
    if (v === 0) continue;
    const [small, large] = k.split("|");
    debts.push(v > 0 ? { from: small, to: large, amount: v } : { from: large, to: small, amount: -v });
  }
  return debts.sort((a, b) => b.amount - a.amount);
}

/**
 * Who owes whom on one expense: what it adds to the debts above. Income counts the other way round: whoever received it owes the others. Which cents
 * go where depends on the order of the people, so that's always the one of the group in `memberIds`, whatever order they have on the expense.
 * The function expense_debts in the database does the same.
 */
export function expenseDebts(memberIds: string[], e: Expense): Debt[] {
  const place = new Map(memberIds.map((id, i) => [id, i]));
  const payers = e.payers.toSorted((a, b) => b.paid_cents - a.paid_cents || (a.member_id < b.member_id ? -1 : 1));
  const splits = e.splits.toSorted((a, b) => place.get(a.member_id)! - place.get(b.member_id)!);
  return pairwiseDebts([{ ...e, payers, splits }], []);
}

/**
 * Simplify debts: settle everyone's net balance with as few payments as practical.
 * Greedily matches the largest debtor with the largest creditor, which yields at most n-1 payments.
 */
export function simplifyDebts(nets: Map<string, number>): Debt[] {
  const creditors: { id: string; amt: number }[] = [];
  const debtors: { id: string; amt: number }[] = [];
  for (const [id, net] of nets) {
    if (net > 0) creditors.push({ id, amt: net });
    else if (net < 0) debtors.push({ id, amt: -net });
  }
  const byAmt = (a: { amt: number; id: string }, b: { amt: number; id: string }) => b.amt - a.amt || a.id.localeCompare(b.id);
  creditors.sort(byAmt);
  debtors.sort(byAmt);

  const debts: Debt[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = Math.min(debtors[i].amt, creditors[j].amt);
    if (amount > 0) debts.push({ from: debtors[i].id, to: creditors[j].id, amount });
    debtors[i].amt -= amount;
    creditors[j].amt -= amount;
    if (debtors[i].amt === 0) i++;
    if (creditors[j].amt === 0) j++;
  }
  return debts;
}

export function groupDebts(memberIds: string[], expenses: Expense[], payments: Payment[], simplify: boolean): { stats: Map<string, MemberStats>; debts: Debt[] } {
  const stats = memberStats(memberIds, expenses, payments);
  const nets = new Map([...stats].map(([id, s]) => [id, s.net]));
  return { stats, debts: simplify ? simplifyDebts(nets) : pairwiseDebts(expenses, payments) };
}

/** What the viewer owes and is owed across groups. Kept per currency: amounts in different currencies never mix. */
export function totalsByCurrency(groups: Pick<GroupSummary, "currency" | "net_cents">[]) {
  const totals = new Map<string, { currency: string; owed: number; owe: number }>();
  for (const g of groups) {
    const t = totals.get(g.currency) ?? { currency: g.currency, owed: 0, owe: 0 };
    if (g.net_cents > 0) t.owed += g.net_cents;
    else t.owe -= g.net_cents;
    totals.set(g.currency, t);
  }
  return [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}
