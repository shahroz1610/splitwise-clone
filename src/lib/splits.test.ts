import { expect, test } from "bun:test";
import { parseDecimal } from "./money";
import { allocate, computeSplits, payersError, splitRemaining } from "./splits";
import type { SplitType } from "./types";

/** Small deterministic generator, so a failure can be reproduced. */
function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

const people = (values: number[]) => values.map((value, i) => ({ member_id: `m${i}`, value }));

function shares(amount: number, type: SplitType, values: number[]) {
  const result = computeSplits(amount, type, people(values));
  if (!result.ok) throw new Error(result.error);
  return result.shares.map((s) => s.share_cents);
}

function error(amount: number, type: SplitType, values: number[]) {
  const result = computeSplits(amount, type, people(values));
  if (result.ok) throw new Error("expected an error");
  return result.error;
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

test("leftover cents go to someone, never lost", () => {
  expect(shares(1000, "equal", [0, 0, 0])).toStrictEqual([334, 333, 333]);
  expect(shares(1, "equal", [0, 0, 0])).toStrictEqual([1, 0, 0]);
  expect(shares(1000, "percent", [33.33, 33.33, 33.34])).toStrictEqual([333, 333, 334]);
  expect(shares(1000, "shares", [2, 1])).toStrictEqual([667, 333]);
});

test("shares always add up to the total and are never negative", () => {
  const rand = random(7);
  for (let i = 0; i < 5000; i++) {
    const amount = 1 + Math.floor(rand() ** 4 * 1e13);
    const weights = Array.from({ length: 1 + Math.floor(rand() * 12) }, () => Math.round(rand() * 10000) / 100);
    weights[0] += 0.01;
    for (const parts of [allocate(amount, weights), shares(amount, "equal", weights), shares(amount, "shares", weights)]) {
      expect(sum(parts), `${amount} over ${weights}`).toBe(amount);
      expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true);
    }
    const total = sum(weights);
    const percents = weights.map((w) => (w / total) * 100);
    expect(sum(shares(amount, "percent", percents))).toBe(amount);
  }
});

test("exact amounts must match the total", () => {
  expect(shares(1250, "exact", [12, 0.5])).toStrictEqual([1200, 50]);
  expect(error(1250, "exact", [12])).toMatch(/0\.50 short of the total/);
  expect(error(1250, "exact", [13])).toMatch(/0\.50 over the total/);
});

test("comma amounts typed per person count in full", () => {
  expect(shares(2000, "exact", [parseDecimal("12,50"), parseDecimal("7,50")])).toStrictEqual([1250, 750]);
});

test("unreadable text is an error in every per-person split, not a skipped person", () => {
  for (const type of ["exact", "percent", "shares"] as const) {
    expect(error(1000, type, [parseDecimal("abc"), 10])).toMatch(/valid number/);
  }
});

/** What each person has after sharing out the rest. `null` is nothing typed. */
function filled(type: "exact" | "percent", amount: number, typed: (number | null)[]) {
  const result = splitRemaining(
    type,
    amount,
    typed.map((value, i) => ({ member_id: `m${i}`, value })),
  );
  if (!result.ok) return result.error;
  return typed.map((value, i) => result.values.get(`m${i}`) ?? value ?? 0);
}

test("what's left goes to the people with nothing typed", () => {
  expect(filled("exact", 1000, [5, null, null])).toEqual([5, 2.5, 2.5]);
  expect(filled("exact", 1000, [null, null, null])).toEqual([3.34, 3.33, 3.33]);
  expect(filled("exact", 1000, [9.99, null, null])).toEqual([9.99, 0.01, 0]);
  expect(filled("percent", 1000, [50, null, null])).toEqual([50, 25, 25]);
  expect(filled("percent", 1000, [null, null, null])).toEqual([33.34, 33.33, 33.33]);
  // A typed 0 leaves someone out.
  expect(filled("exact", 1000, [5, 0, null])).toEqual([5, 0, 5]);
});

test("if everyone has something, what's left is added on top evenly", () => {
  expect(filled("exact", 1000, [5, 2])).toEqual([6.5, 3.5]);
  expect(filled("exact", 1000, [5, 2, 0])).toEqual([6.5, 3.5, 0]);
  expect(filled("exact", 1000, [5, 4.99])).toEqual([5.01, 4.99]);
  expect(filled("percent", 1000, [50, 20])).toEqual([65, 35]);
});

test("percentages finer than hundredths still come to exactly 100", () => {
  expect(filled("percent", 1000, [33.333, null, null])).toEqual([33.333, 33.334, 33.333]);
  expect(filled("percent", 1000, [33.333, 33.333])).toEqual([50, 50]);
});

test("nothing is shared out when it can't be, and the reason is given", () => {
  expect(filled("exact", 1000, [5, 5])).toEqual([5, 5]);
  expect(filled("exact", 1000, [5, 5, null])).toEqual([5, 5, 0]);
  expect(filled("exact", 1000, [11, null])).toMatch(/over the total/);
  expect(filled("percent", 1000, [60, 40.01])).toMatch(/over 100%/);
  expect(filled("exact", NaN, [null])).toMatch(/amount first/);
  expect(filled("exact", 1000, [NaN, null])).toMatch(/can't be read/);
  expect(filled("exact", 1000, [-5, null])).toMatch(/negative/);
  expect(filled("exact", 1000, [0, 0])).toMatch(/Clear someone's 0/);
});

test("after sharing out the rest, the split is always accepted", () => {
  const rand = random(11);
  for (let i = 0; i < 3000; i++) {
    const count = 1 + Math.floor(rand() * 9);
    const amount = 1 + Math.floor(rand() ** 4 * 1e9);
    for (const type of ["exact", "percent"] as const) {
      const [total, unit] = type === "exact" ? [amount / 100, 100] : [100, [100, 1000][i % 2]];
      const typed = Array.from({ length: count }, () => (rand() < 0.4 ? null : Math.floor(((rand() * total) / count) * unit) / unit));
      const values = filled(type, amount, typed);
      if (typeof values === "string") {
        expect(values).toMatch(/Clear someone's 0/);
        continue;
      }
      expect(typed.every((before, m) => values[m] >= (before ?? 0))).toBe(true);
      expect(sum(shares(amount, type, values))).toBe(amount);
      expect(sum(values.map((v) => Math.round(v * 1000)))).toBe(Math.round(total * 1000));
    }
  }
});

test("rejects other bad input", () => {
  expect(error(0, "equal", [0])).toMatch(/greater than zero/);
  expect(error(1000, "equal", [])).toMatch(/at least one person/);
  expect(error(1000, "exact", [-1, 11])).toMatch(/negative/);
  expect(error(1000, "percent", [50, 40])).toMatch(/90%/);
  expect(error(1000, "shares", [0, 0])).toMatch(/at least one person a share/);
  const twice = computeSplits(1000, "equal", [
    { member_id: "a", value: 0 },
    { member_id: "a", value: 0 },
  ]);
  expect(twice.ok).toBe(false);
});

test("what's wrong with the payers is said in the words of an expense or of money back", () => {
  const paid = (...cents: number[]) => cents.map((paid_cents, i) => ({ member_id: `m${i}`, paid_cents }));
  expect(payersError("expense", 1000, paid(999, 1))).toBeNull();
  expect(payersError("expense", 1000, paid(700, 100))).toBe("Who paid: amounts add up to 8.00, 2.00 short of the total.");
  expect(payersError("income", 1000, paid(1000, 1))).toBe("Who received it: amounts add up to 10.01, 0.01 over the total.");
  expect(payersError("income", 1000, [])).toBe("Choose who received it.");
  expect(payersError("expense", 1000, paid(1000, 0))).toBe("Enter an amount greater than zero for everyone who paid.");
  expect(payersError("expense", 1000, [...paid(500), ...paid(500)])).toBe("A person appears twice in who paid.");
  expect(payersError("expense", 1000, paid(NaN))).toBe("Enter an amount greater than zero for everyone who paid.");
});
