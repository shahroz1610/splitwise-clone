import { expect, test } from "bun:test";
import { type Debt, groupDebts, memberStats, pairwiseDebts, simplifyDebts, totalsByCurrency } from "./balances";
import { allocate } from "./splits";
import type { Expense, Payment } from "./types";

function expense(paid_by: string, shares: Record<string, number>): Expense {
  const splits = Object.entries(shares).map(([member_id, share_cents]) => ({ member_id, share_cents, input_value: null }));
  return {
    id: "e",
    description: "Test",
    amount_cents: splits.reduce((a, s) => a + s.share_cents, 0),
    paid_by,
    category: "general",
    split_type: "exact",
    expense_date: "2026-01-01",
    notes: null,
    created_at: "",
    updated_at: "",
    splits,
  };
}

function payment(from_member: string, to_member: string, amount_cents: number): Payment {
  return { id: "p", from_member, to_member, amount_cents, payment_date: "2026-01-01", note: null, created_at: "" };
}

/** Random but reproducible history between `ids`. */
function history(ids: string[], seed: number) {
  const next = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const expenses = Array.from({ length: 30 }, () => {
    const parts = allocate(
      1 + next(100000),
      ids.map((_, i) => next(4) + (i === 0 ? 1 : 0)),
    );
    return expense(ids[next(ids.length)], Object.fromEntries(ids.map((id, i) => [id, parts[i]])));
  });
  const payments = Array.from({ length: 10 }, () => {
    const from = next(ids.length);
    return payment(ids[from], ids[(from + 1 + next(ids.length - 1)) % ids.length], 1 + next(20000));
  });
  return { expenses, payments };
}

/** Net balances left once every debt in `debts` has been paid. */
function afterPaying(nets: Map<string, number>, debts: Debt[]) {
  const left = new Map(nets);
  for (const d of debts) {
    left.set(d.from, left.get(d.from)! + d.amount);
    left.set(d.to, left.get(d.to)! - d.amount);
  }
  return [...left.values()];
}

test("nets sum to zero, and both kinds of debt settle every net to zero", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  for (let seed = 1; seed <= 300; seed++) {
    const { expenses, payments } = history(ids.slice(0, 2 + (seed % 5)), seed);
    const nets = new Map([...memberStats(ids, expenses, payments)].map(([id, s]) => [id, s.net]));
    expect([...nets.values()].reduce((a, b) => a + b, 0)).toBe(0);

    const simplified = simplifyDebts(nets);
    expect(simplified.every((d) => d.amount > 0 && d.from !== d.to)).toBe(true);
    expect(simplified.length <= Math.max(0, [...nets.values()].filter(Boolean).length - 1)).toBe(true);
    expect(afterPaying(nets, simplified).every((n) => n === 0)).toBe(true);
    expect(afterPaying(nets, pairwiseDebts(expenses, payments)).every((n) => n === 0)).toBe(true);
  }
});

test("member stats separate paid, share and payments", () => {
  const stats = memberStats(["a", "b"], [expense("a", { a: 400, b: 600 })], [payment("b", "a", 250)]);
  expect(stats.get("a")).toStrictEqual({ net: 350, paid: 1000, share: 400, sent: 0, received: 250 });
  expect(stats.get("b")).toStrictEqual({ net: -350, paid: 0, share: 600, sent: 250, received: 0 });
});

test("pairwise debts shrink, clear and flip as payments come in", () => {
  const expenses = [expense("a", { a: 500, b: 500 }), expense("b", { a: 200, b: 200 })];
  expect(pairwiseDebts(expenses, [])).toStrictEqual([{ from: "b", to: "a", amount: 300 }]);
  expect(pairwiseDebts(expenses, [payment("b", "a", 100)])).toStrictEqual([{ from: "b", to: "a", amount: 200 }]);
  expect(pairwiseDebts(expenses, [payment("b", "a", 300)])).toStrictEqual([]);
  expect(pairwiseDebts(expenses, [payment("b", "a", 450)])).toStrictEqual([{ from: "a", to: "b", amount: 150 }]);
});

test("simplifying removes the middle person", () => {
  const expenses = [expense("b", { a: 1000 }), expense("c", { b: 1000 })];
  expect(groupDebts(["a", "b", "c"], expenses, [], false).debts.length).toBe(2);
  expect(groupDebts(["a", "b", "c"], expenses, [], true).debts).toStrictEqual([{ from: "a", to: "c", amount: 1000 }]);
});

test("archived members keep counting in past expenses", () => {
  // "gone" settled up and was archived; they aren't in the active list but their history still is.
  const expenses = [expense("gone", { a: 500, gone: 500 }), expense("a", { a: 300, b: 300 })];
  const { stats, debts } = groupDebts(["a", "b"], expenses, [payment("a", "gone", 500)], true);
  expect(stats.get("gone")!.net).toBe(0);
  expect([...stats.values()].reduce((n, s) => n + s.net, 0)).toBe(0);
  expect(debts).toStrictEqual([{ from: "b", to: "a", amount: 300 }]);
});

test("totals across groups never mix currencies", () => {
  const totals = totalsByCurrency([
    { currency: "USD", net_cents: 500 },
    { currency: "INR", net_cents: -900 },
    { currency: "USD", net_cents: -200 },
    { currency: "INR", net_cents: 0 },
  ]);
  expect(totals).toStrictEqual([
    { currency: "INR", owed: 0, owe: 900 },
    { currency: "USD", owed: 500, owe: 200 },
  ]);
});
