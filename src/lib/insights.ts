import { signed } from "./balances";
import type { Expense } from "./types";

export interface Spending {
  total: number;
  byCategory: Map<string, number>;
  /** By "2026-01", oldest first. */
  byMonth: [month: string, cents: number][];
}

/**
 * What was spent in cents, by the whole group or as one person's share. Money that came back is taken off its own category and
 * month, so any of these can be below zero.
 */
export function spending(expenses: Expense[], memberId: string | null): Spending {
  let total = 0;
  const byCategory = new Map<string, number>();
  const byMonth = new Map<string, number>();
  for (const e of expenses) {
    const cents = signed(e, memberId ? (e.splits.find((s) => s.member_id === memberId)?.share_cents ?? 0) : e.amount_cents);
    const month = e.expense_date.slice(0, 7);
    total += cents;
    byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + cents);
    byMonth.set(month, (byMonth.get(month) ?? 0) + cents);
  }
  return { total, byCategory, byMonth: [...byMonth].sort(([a], [b]) => a.localeCompare(b)) };
}
