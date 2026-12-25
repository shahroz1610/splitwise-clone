import { type Debt, expenseDebts, groupDebts, memberStats, pairwiseDebts } from "./balances";
import type { Expense, Payment, PaymentPart } from "./types";

/** What payments say they're for: how much from whom to whom, by expense id. Expenses no payment is for aren't in it. */
export type Covered = Map<string, Map<string, number>>;

const pair = (from: string, to: string) => `${from}>${to}`;

export function coveredBy(payments: Payment[]): Covered {
  const covered: Covered = new Map();
  for (const p of payments) {
    for (const { expense_id, amount_cents } of p.parts) {
      const pairs = covered.get(expense_id) ?? new Map<string, number>();
      const key = pair(p.from_member, p.to_member);
      covered.set(expense_id, pairs.set(key, (pairs.get(key) ?? 0) + amount_cents));
    }
  }
  return covered;
}

/** What someone owes someone on an expense, and how much of that payments say they were for. */
export interface ExpenseDebt extends Debt {
  covered: number;
}

export function debtsOn(memberIds: string[], e: Expense, covered: Covered): ExpenseDebt[] {
  // The database keeps it from being more, but the two may have been loaded a moment apart.
  return expenseDebts(memberIds, e).map((d) => ({ ...d, covered: Math.min(d.amount, covered.get(e.id)?.get(pair(d.from, d.to)) ?? 0) }));
}

export interface OpenExpense {
  expense: Expense;
  /** What no payment is for yet. */
  open: number;
}

/** The expenses on which `from` still has something open with `to`, going by what payments say they're for. Oldest first. */
export function openExpenses(memberIds: string[], expenses: Expense[], payments: Payment[], from: string, to: string): OpenExpense[] {
  const covered = coveredBy(payments);
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return expenses
    .flatMap((expense) => {
      const debt = debtsOn(memberIds, expense, covered).find((d) => d.from === from && d.to === to);
      return debt && debt.covered < debt.amount ? [{ expense, open: debt.amount - debt.covered }] : [];
    })
    .sort(({ expense: a }, { expense: b }) => compare(a.expense_date, b.expense_date) || compare(a.created_at, b.created_at) || compare(a.id, b.id));
}

/**
 * How much `from` still owes `to` for what was between the two, whatever payments say they were for. With simplified debts it's also never more than `from`
 * owes in all, because the rest is settled between others.
 */
export function stillOwed(memberIds: string[], expenses: Expense[], payments: Payment[], simplify: boolean) {
  const debts = pairwiseDebts(expenses, payments);
  const stats = simplify ? memberStats(memberIds, expenses, payments) : null;
  return (from: string, to: string): number => {
    const between = debts.find((d) => d.from === from && d.to === to)?.amount ?? 0;
    return stats ? Math.min(between, Math.max(0, -(stats.get(from)?.net ?? 0))) : between;
  };
}

/**
 * How much `from` could have a reason to pay `to`: what's between the two, or what Balances shows if that's more, because simplified debts also go through
 * other people. `inAll` is true if that's everything `from` owes.
 */
export function owedAtMost(memberIds: string[], expenses: Expense[], payments: Payment[], simplify: boolean, from: string, to: string): { cents: number; inAll: boolean } {
  const { stats, debts } = groupDebts(memberIds, expenses, payments, simplify);
  const shown = debts.find((d) => d.from === from && d.to === to)?.amount ?? 0;
  const cents = Math.max(shown, stillOwed(memberIds, expenses, payments, simplify)(from, to));
  return { cents, inAll: simplify && cents === Math.max(0, -(stats.get(from)?.net ?? 0)) };
}

/** Spread a payment over the expenses it's for, in their order, until nothing is left of it. So it may be for only part of the last one. */
export function spread(amountCents: number, chosen: OpenExpense[]): PaymentPart[] {
  let left = Math.max(amountCents, 0);
  return chosen.flatMap(({ expense, open }) => {
    const amount_cents = Math.min(left, open);
    left -= amount_cents;
    return amount_cents > 0 ? [{ expense_id: expense.id, amount_cents }] : [];
  });
}
