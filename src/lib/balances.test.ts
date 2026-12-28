import { expect, test } from "bun:test";
import { balanceChange, type Debt, groupDebts, memberStats, pairwiseDebts, simplifyDebts, totalsByCurrency } from "./balances";
import { allocate } from "./splits";
import type { Expense, ExpenseKind, Payment } from "./types";

/** `paid` is one person, or what each of several paid. */
function expense(paid: string | Record<string, number>, shares: Record<string, number>, kind: ExpenseKind = "expense"): Expense {
  const splits = Object.entries(shares).map(([member_id, share_cents]) => ({ member_id, share_cents, input_value: null }));
  const amount_cents = splits.reduce((a, s) => a + s.share_cents, 0);
  return {
    id: "e",
    kind,
    description: "Test",
    amount_cents,
    payers: Object.entries(typeof paid === "string" ? { [paid]: amount_cents } : paid).map(([member_id, paid_cents]) => ({ member_id, paid_cents })),
    category: "general",
    split_type: "exact",
    expense_date: "2026-01-01",
    notes: null,
    created_at: "",
    updated_at: "",
    schedule_id: null,
    splits,
  };
}

function payment(from_member: string, to_member: string, amount_cents: number): Payment {
  return { id: "p", from_member, to_member, amount_cents, payment_date: "2026-01-01", note: null, created_at: "", updated_at: "", parts: [], deleted_parts: [] };
}

/** Random but reproducible history between `ids`. */
function history(ids: string[], seed: number) {
  const next = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const expenses = Array.from({ length: 30 }, () => {
    // Mostly small amounts, where the rounding shows, and some so large that multiplying two of them isn't exact.
    const total = next(3) ? 1 + next(300) : 1 + next(100000) * (next(2) ? 1 : 10_000_019);
    const divide = () => {
      const parts = allocate(
        total,
        ids.map((_, i) => next(4) + (i === 0 ? 1 : 0)),
      );
      return Object.fromEntries(ids.map((id, i) => [id, parts[i]]));
    };
    const paid = Object.fromEntries(Object.entries(divide()).filter(([, cents]) => cents > 0));
    return expense(next(3) ? paid : ids[next(ids.length)], divide(), next(4) ? "expense" : "income");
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
    // Also for each expense by itself, where nothing can cancel out.
    for (const e of expenses) {
      const change = new Map(ids.map((id) => [id, balanceChange(e, id)]));
      expect(afterPaying(change, pairwiseDebts([e], [])).every((n) => n === 0)).toBe(true);
    }
  }
});

test("shares are owed to several payers in proportion to what they paid", () => {
  const debts = (e: Expense) => Object.fromEntries(pairwiseDebts([e], []).map((d) => [`${d.from}>${d.to}`, d.amount]));
  expect(debts(expense({ a: 6000, b: 3000 }, { c: 4500, d: 4500 }))).toEqual({ "c>a": 3000, "d>a": 3000, "c>b": 1500, "d>b": 1500 });
  // a covered 60% of b's 50, and b 40% of a's: 30 - 20.
  expect(debts(expense({ a: 6000, b: 4000 }, { a: 5000, b: 5000 }))).toEqual({ "b>a": 1000 });
  // Someone who paid exactly their share still owes the others part of it, and is owed as much.
  expect(debts(expense({ a: 100, b: 100 }, { a: 100, b: 50, c: 50 }))).toEqual({ "a>b": 25, "c>a": 25, "c>b": 25 });
  // No whole cents to be had: nobody is more than a cent or so away from their exact part.
  for (let n = 1; n <= 200; n++) {
    const [paid, shared] = [allocate(n, [5, 3, 1]), allocate(n, [1, 1, 1, 1])];
    const e = expense({ a: paid[0], b: paid[1], c: paid[2] }, { d: shared[0], e: shared[1], f: shared[2], g: shared[3] });
    for (const { from, to, amount } of pairwiseDebts([e], [])) {
      const exact = (e.splits.find((s) => s.member_id === from)!.share_cents * e.payers.find((p) => p.member_id === to)!.paid_cents) / n;
      expect(Math.abs(amount - exact)).toBeLessThan(2);
    }
  }
});

test("income is an expense the other way round: whoever received it owes the others", () => {
  // The landlord returned 900 to a, and 100 to b.
  const deposit = expense({ a: 900, b: 100 }, { a: 250, b: 250, c: 500 }, "income");
  const stats = memberStats(["a", "b", "c"], [deposit], []);
  expect(stats.get("a")).toStrictEqual({ net: -650, paid: -900, share: -250, sent: 0, received: 0 });
  expect(["a", "b", "c"].map((id) => balanceChange(deposit, id))).toEqual([-650, 150, 500]);
  expect(pairwiseDebts([deposit], [])).toStrictEqual([
    { from: "a", to: "c", amount: 450 },
    { from: "a", to: "b", amount: 200 },
    { from: "b", to: "c", amount: 50 },
  ]);
  // It undoes the expense it gives back.
  const paid = expense({ a: 900, b: 100 }, { a: 250, b: 250, c: 500 });
  expect(pairwiseDebts([paid, deposit], [])).toStrictEqual([]);
  expect([...memberStats([], [paid, deposit], []).values()].every((s) => s.net === 0 && s.paid === 0 && s.share === 0)).toBe(true);
});

test("what one expense changes for someone", () => {
  const e = expense({ a: 700, b: 300 }, { a: 250, b: 300, c: 450 });
  expect(["a", "b", "c", "d"].map((id) => balanceChange(e, id))).toEqual([450, 0, -450, 0]);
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
