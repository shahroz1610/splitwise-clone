import { decimalsOf } from "./currency";
import type { Bill, Expense, ExpenseInput } from "./types";

type FormFields = "kind" | "description" | "amount_cents" | "original" | "payers" | "category" | "split_type" | "expense_date" | "notes" | "splits";

/** An expense that isn't saved yet, as the form takes one to be changed, with its bill if it's split by item. `own` is what the group counts in now. */
export function toCorrect(input: ExpenseInput, own: string): { expense: Pick<Expense, FormFields>; bill?: Bill } {
  const { original, bill, payers, entries, ...rest } = input;
  // If the group counts in what it was paid in by now, there's nothing to convert any more. Its own amounts are always in hundredths.
  const isOwn = original?.currency === own;
  const amount = (n: number) => (isOwn ? Math.round((n * 100) / 10 ** decimalsOf(own)) : n);
  // A rate only leads to the currency it was entered for.
  const fits = original?.to === own;
  return {
    expense: {
      ...rest,
      amount_cents: amount(original?.amount ?? input.amount_cents),
      ...(original &&
        !isOwn && { original: { currency: original.currency, amount: original.amount, rate: fits ? original.rate : "", rate_date: fits ? original.rate_date : null } }),
      payers: payers.map((p) => ({ member_id: p.member_id, paid_cents: amount(p.paid_cents) })),
      splits: entries.map((e) => ({ member_id: e.member_id, share_cents: 0, input_value: e.value })),
    },
    bill: bill
      ? {
          items: bill.items.map((i) => ({ ...i, amount_cents: amount(i.amount_cents) })),
          tax_cents: amount(bill.tax_cents),
          tip_cents: amount(bill.tip_cents),
          discount_cents: amount(bill.discount_cents),
        }
      : undefined,
  };
}
