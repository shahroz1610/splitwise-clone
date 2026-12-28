import { expect, test } from "bun:test";
import { toCorrect } from "./correct-waiting";
import type { ExpenseInput } from "./types";

const input: ExpenseInput = {
  kind: "expense",
  description: "Dinner",
  amount_cents: 2726,
  payers: [{ member_id: "a", paid_cents: 1000 }],
  category: "food",
  split_type: "exact",
  expense_date: "2026-12-23",
  notes: "",
  entries: [{ member_id: "b", value: 1000 }],
  bill: null,
};
const original = { currency: "JPY", to: "USD", amount: 1000, rate: "0.02726", rate_date: null };

test("one in the group's currency is as it was entered", () => {
  expect(toCorrect(input, "USD")).toEqual({
    expense: {
      ...{ kind: "expense", description: "Dinner", amount_cents: 2726, category: "food", split_type: "exact", expense_date: "2026-12-23", notes: "" },
      payers: [{ member_id: "a", paid_cents: 1000 }],
      splits: [{ member_id: "b", share_cents: 0, input_value: 1000 }],
    } as ReturnType<typeof toCorrect>["expense"],
    bill: undefined,
  });
});

test("one in another currency has the amounts that were paid, and its rate", () => {
  expect(toCorrect({ ...input, original }, "USD").expense).toMatchObject({ amount_cents: 1000, original: { currency: "JPY", amount: 1000, rate: "0.02726" } });
});

test("a rate to what the group counted in before is left out", () => {
  expect(toCorrect({ ...input, original }, "EUR").expense).toMatchObject({ amount_cents: 1000, original: { currency: "JPY", rate: "", rate_date: null } });
});

test("if the group counts in what it was paid in by now, there's no rate, and the amounts are in hundredths", () => {
  const bill = { items: [{ id: null, name: "Tea", amount_cents: 900, member_ids: ["b"] }], tax_cents: 100, tip_cents: 0, discount_cents: 0 };
  const { expense, bill: items } = toCorrect({ ...input, split_type: "itemized", bill, original }, "JPY");
  expect(expense.original).toBeUndefined();
  expect(expense).toMatchObject({ amount_cents: 100_000, payers: [{ paid_cents: 100_000 }] });
  expect(items).toMatchObject({ items: [{ amount_cents: 90_000 }], tax_cents: 10_000 });
});
