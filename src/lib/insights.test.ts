import { expect, test } from "bun:test";
import { spending } from "./insights";
import type { Expense } from "./types";

const expense = (category: string, expense_date: string, shares: [a: number, b: number], kind: Expense["kind"] = "expense"): Expense => ({
  id: "e",
  kind,
  description: "Test",
  amount_cents: shares[0] + shares[1],
  payers: [{ member_id: "a", paid_cents: shares[0] + shares[1] }],
  category,
  split_type: "exact",
  expense_date,
  notes: null,
  created_at: "",
  updated_at: "",
  schedule_id: null,
  splits: [
    { member_id: "a", share_cents: shares[0], input_value: null },
    { member_id: "b", share_cents: shares[1], input_value: null },
  ],
});

const expenses = [
  expense("shopping", "2026-02-10", [200, 0], "income"),
  expense("food", "2026-01-05", [600, 400]),
  expense("shopping", "2026-01-20", [50, 50]),
  expense("food", "2026-02-01", [30, 70]),
];

test("money back is taken off its own category and month, which can go below zero", () => {
  const { total, byCategory, byMonth } = spending(expenses, null);
  expect(total).toBe(1000);
  expect(Object.fromEntries(byCategory)).toEqual({ food: 1100, shopping: -100 });
  expect(byMonth).toEqual([
    ["2026-01", 1100],
    ["2026-02", -100],
  ]);
});

test("one person's part counts only their shares, of money back too", () => {
  expect(Object.fromEntries(spending(expenses, "a").byCategory)).toEqual({ food: 630, shopping: -150 });
  expect(spending(expenses, "b")).toMatchObject({
    total: 520,
    byMonth: [
      ["2026-01", 450],
      ["2026-02", 70],
    ],
  });
  expect(spending(expenses, "c").total).toBe(0);
});
