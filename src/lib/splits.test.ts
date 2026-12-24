import { expect, test } from "bun:test";
import { parseDecimal } from "./money";
import { allocate, computeSplits } from "./splits";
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
