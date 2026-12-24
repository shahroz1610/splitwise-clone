import { expect, test } from "bun:test";
import { billTotal, splitBill } from "./bill";
import { allocate, allocateExactly } from "./splits";
import type { Bill } from "./types";

/** As in splits.test.ts. */
function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

/** Items as [cents, who had it], with a letter for each person. */
function bill(items: [cents: number, people: string][], { tax = 0, tip = 0, discount = 0 } = {}): Bill {
  return {
    items: items.map(([amount_cents, people], i) => ({ id: null, name: `Item ${i}`, amount_cents, member_ids: [...people] })),
    tax_cents: tax,
    tip_cents: tip,
    discount_cents: discount,
  };
}

function shares(b: Bill): Record<string, number> {
  const result = splitBill(b);
  if (!result.ok) throw new Error(result.error);
  return Object.fromEntries(result.shares.map((s) => [s.member_id, s.share_cents]));
}

function error(b: Bill) {
  const result = splitBill(b);
  if (result.ok) throw new Error("expected an error");
  return result.error;
}

const sum = (parts: Record<string, number>) => Object.values(parts).reduce((x, y) => x + y, 0);

test("everyone owes their items, and an equal part of what they shared", () => {
  expect(
    shares(
      bill([
        [1200, "a"],
        [900, "b"],
        [600, "abc"],
      ]),
    ),
  ).toStrictEqual({ a: 1400, b: 1100, c: 200 });
});

test("tax, tip and discount go by what each person's items come to", () => {
  const items: [number, string][] = [
    [3000, "a"],
    [1000, "b"],
  ];
  expect(shares(bill(items, { tax: 400 }))).toStrictEqual({ a: 3300, b: 1100 });
  expect(shares(bill(items, { tax: 400, tip: 800, discount: 200 }))).toStrictEqual({ a: 3750, b: 1250 });
  expect(shares(bill(items, { discount: 3999 }))).toStrictEqual({ a: 1, b: 0 });
});

test("it's rounded once, at the end", () => {
  // Three items of 1.00 for three people are 1.00 each. Rounding each item would give someone 1.02.
  expect(
    shares(
      bill([
        [100, "abc"],
        [100, "abc"],
        [100, "abc"],
      ]),
    ),
  ).toStrictEqual({ a: 100, b: 100, c: 100 });
  // A third of 10.00 and half of 5.00 is 5.8333, with 10% on top 6.41666…. For c it's 3.66666…. All three lose the same, so the two cents left go to a and b.
  expect(
    shares(
      bill(
        [
          [1000, "abc"],
          [500, "ab"],
        ],
        { tip: 150 },
      ),
    ),
  ).toStrictEqual({ a: 642, b: 642, c: 366 });
});

test("odd cents that could go to anyone go by id, whoever was tapped first", () => {
  expect(shares(bill([[100, "abc"]]))).toStrictEqual({ a: 34, b: 33, c: 33 });
  expect(shares(bill([[100, "cba"]]))).toStrictEqual({ a: 34, b: 33, c: 33 });
  expect(shares(bill([[1, "ba"]]))).toStrictEqual({ a: 1, b: 0 });
});

test("shares always add up, are within a cent of exact, and don't depend on the order of anything", () => {
  const rand = random(18);
  const below = (n: number) => Math.floor(rand() * n);
  const shuffled = <T>(list: T[]) =>
    list
      .map((x) => [rand(), x] as const)
      .sort(([a], [b]) => a - b)
      .map(([, x]) => x);
  for (let round = 0; round < 4000; round++) {
    const people = Array.from({ length: 1 + below(12) }, (_, i) => String.fromCharCode(97 + i));
    const size = 10 ** (1 + below(9));
    const items = Array.from(
      { length: 1 + below(20) },
      () =>
        [
          1 + below(size),
          shuffled(people)
            .slice(0, 1 + below(people.length))
            .join(""),
        ] as [number, string],
    );
    const itemsTotal = items.reduce((a, [cents]) => a + cents, 0);
    const extras = { tax: rand() < 0.5 ? 0 : below(size), tip: rand() < 0.5 ? 0 : below(size), discount: rand() < 0.5 ? 0 : below(itemsTotal) };
    const b = bill(items, extras);
    const total = billTotal(b);
    const parts = shares(b);

    expect(sum(parts), JSON.stringify(b)).toBe(total);
    expect(Object.keys(parts)).toEqual([...new Set(items.flatMap(([, who]) => [...who]))].sort());
    for (const [person, cents] of Object.entries(parts)) {
      const had = items.reduce((a, [amount, who]) => a + (who.includes(person) ? amount / who.length : 0), 0);
      expect(Number.isInteger(cents) && cents >= 0).toBe(true);
      expect(Math.abs(cents - (had * total) / itemsTotal)).toBeLessThan(1.001);
    }
    const mixed = bill(
      shuffled(items).map(([cents, who]) => [cents, shuffled([...who]).join("")]),
      extras,
    );
    expect(shares(mixed)).toEqual(parts);
  }
});

test("a hundred items of the largest amounts, shared by numbers of people with nothing in common, still add up", () => {
  const people = Array.from({ length: 53 }, (_, i) => String.fromCharCode(200 + i)).join("");
  const items = Array.from({ length: 100 }, (_, i) => [99_999_999_999 - i, people.slice(0, 1 + (i % 53))] as [number, string]);
  const b = bill(items, { tax: 1, discount: 3 });
  expect(sum(shares(b))).toBe(billTotal(b));
});

test("exact weights are shared out like others, and equal ones always tie", () => {
  expect(allocateExactly(1000, [1, 1, 1].map(BigInt))).toEqual(allocate(1000, [1, 1, 1]));
  expect(allocateExactly(1000, [2, 1].map(BigInt))).toEqual([667, 333]);
  const huge = BigInt(10) ** BigInt(40);
  expect(allocateExactly(10 ** 13, [huge, huge, huge])).toEqual([3333333333334, 3333333333333, 3333333333333]);
});

test("says what's wrong with a bill", () => {
  const good = bill([
    [100, "a"],
    [200, "ab"],
  ]);
  const second = (change: object): Bill => ({ ...good, items: [good.items[0], { ...good.items[1], ...change }] });
  expect(splitBill(good).ok).toBe(true);
  expect(error({ ...good, items: [] })).toBe("Add at least one item.");
  expect(error(second({ name: "  " }))).toBe("Item 2: say what it is.");
  expect(error(second({ name: "x".repeat(101) }))).toEndWith("the name is too long.");
  expect(error(second({ name: "Wine", amount_cents: 0 }))).toBe("Item 2 (“Wine”): enter an amount greater than zero.");
  for (const amount_cents of [NaN, -5, 1.5, Infinity]) expect(error(second({ amount_cents }))).toContain("enter an amount greater than zero");
  expect(error(second({ name: "Wine", member_ids: [] }))).toBe("Item 2 (“Wine”): choose who had it.");
  expect(error(second({ name: "Wine", member_ids: ["a", "b", "a"] }))).toBe("Item 2 (“Wine”): someone is on it twice.");
  expect(error({ ...good, tax_cents: NaN })).toBe("Enter a valid amount for the tax, or leave it empty.");
  expect(error({ ...good, tip_cents: 1e13 + 1 })).toBe("The tip is too large.");
  expect(error(second({ name: "Wine", amount_cents: 1e13 + 1 }))).toBe("Item 2 (“Wine”): the amount is too large.");
  expect(error(second({ name: "\u200b\u3164" }))).toBe("Item 2: say what it is.");
  expect(error({ ...good, tip_cents: -1 })).toBe("The tip can't be negative.");
  expect(error({ ...good, discount_cents: -1 })).toBe("The discount can't be negative.");
  expect(error({ ...good, discount_cents: 300 })).toBe("The discount has to be less than everything else together.");
  const items = (n: number) => bill(Array.from({ length: n }, () => [1, "a"]));
  expect(splitBill(items(100)).ok).toBe(true);
  expect(error(items(101))).toBe("An expense can have at most 100 items.");
});
