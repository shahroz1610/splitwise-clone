import { MAX_CENTS } from "./money";
import { allocateExactly, type SplitResult } from "./splits";
import { isVisible } from "./text";
import type { Bill, BillItem } from "./types";

export const MAX_ITEMS = 100;
export const MAX_ITEM_NAME = 100;

/** How messages refer to an item: by where it is, because several can have the same name. */
export const itemLabel = (name: string, index: number) => `Item ${index + 1}${isVisible(name) ? ` (“${name.trim()}”)` : ""}`;

/** Items, tax and tip, less the discount. NaN if one of them is. */
export function billTotal({ items, tax_cents, tip_cents, discount_cents }: Bill): number {
  return items.reduce((a, i) => a + i.amount_cents, 0) + tax_cents + tip_cents - discount_cents;
}

function itemError({ name, amount_cents, member_ids }: BillItem): string | null {
  if (!isVisible(name)) return "say what it is.";
  if (name.trim().length > MAX_ITEM_NAME) return "the name is too long.";
  if (!Number.isInteger(amount_cents) || amount_cents <= 0) return "enter an amount greater than zero.";
  if (amount_cents > MAX_CENTS) return "the amount is too large.";
  if (member_ids.length === 0) return "choose who had it.";
  if (new Set(member_ids).size !== member_ids.length) return "someone is on it twice.";
  return null;
}

/** What's wrong with a bill, or null if nothing is. */
export function billError(bill: Bill): string | null {
  const { items } = bill;
  if (items.length === 0) return "Add at least one item.";
  if (items.length > MAX_ITEMS) return `An expense can have at most ${MAX_ITEMS} items.`;
  for (const [i, item] of items.entries()) {
    const wrong = itemError(item);
    if (wrong) return `${itemLabel(item.name, i)}: ${wrong}`;
  }
  for (const [what, cents] of [
    ["tax", bill.tax_cents],
    ["tip", bill.tip_cents],
    ["discount", bill.discount_cents],
  ] as const) {
    if (!Number.isInteger(cents)) return `Enter a valid amount for the ${what}, or leave it empty.`;
    if (cents < 0) return `The ${what} can't be negative.`;
    if (cents > MAX_CENTS) return `The ${what} is too large.`;
  }
  if (billTotal(bill) <= 0) return "The discount has to be less than everything else together.";
  return null;
}

/**
 * What everyone on a bill owes. Someone's part of the total is what their part of the items is of all items, so tax, tip and discount are
 * shared in that proportion. It's all one exact calculation, rounded once at the end. Leftover cents that could go to several people go by
 * their ids, so neither the order of the items nor where this runs makes a difference. `total` is for a bill in another currency than the group's: what it
 * came to in the group's.
 */
export function splitBill(bill: Bill, total = billTotal(bill)): SplitResult {
  const error = billError(bill);
  if (error) return { ok: false, error };
  // Counted in a fraction of a cent that every item can be divided into.
  const unit = bill.items.map((i) => BigInt(i.member_ids.length)).reduce(commonMultiple);
  const weights = new Map<string, bigint>();
  for (const { amount_cents, member_ids } of bill.items) {
    const each = (BigInt(amount_cents) * unit) / BigInt(member_ids.length);
    for (const id of member_ids) weights.set(id, (weights.get(id) ?? BigInt(0)) + each);
  }
  const ids = [...weights.keys()].sort();
  const parts = allocateExactly(
    total,
    ids.map((id) => weights.get(id)!),
  );
  return { ok: true, shares: ids.map((member_id, i) => ({ member_id, share_cents: parts[i], input_value: null })) };
}

function commonMultiple(a: bigint, b: bigint): bigint {
  let [x, y] = [a, b];
  while (y) [x, y] = [y, x % y];
  return (a / x) * b;
}
