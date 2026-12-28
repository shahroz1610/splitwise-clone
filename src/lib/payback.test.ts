import { expect, test } from "bun:test";
import { balanceChange, expenseDebts, groupDebts, memberStats, pairwiseDebts } from "./balances";
import { splitBill } from "./bill";
import { coveredBy, debtsOn, openExpenses, owedAtMost, spread, stillOwed } from "./payback";
import { allocate, computeSplits } from "./splits";
import type { Expense, ExpenseKind, Payment, PaymentPart } from "./types";

const IDS = ["a", "b", "c", "d", "e"];

function expense(paid: Record<string, number>, shares: Record<string, number>, { kind = "expense" as ExpenseKind, id = "x", date = "2026-01-01" } = {}): Expense {
  const splits = Object.entries(shares).map(([member_id, share_cents]) => ({ member_id, share_cents, input_value: null }));
  return {
    id,
    kind,
    description: id,
    amount_cents: splits.reduce((a, s) => a + s.share_cents, 0),
    payers: Object.entries(paid).map(([member_id, paid_cents]) => ({ member_id, paid_cents })),
    category: "general",
    split_type: "exact",
    expense_date: date,
    notes: null,
    created_at: "",
    updated_at: "",
    schedule_id: null,
    splits,
  };
}

const payment = (from_member: string, to_member: string, amount_cents: number, parts: PaymentPart[] = []): Payment => ({
  id: "p",
  from_member,
  to_member,
  amount_cents,
  payment_date: "2026-01-01",
  note: null,
  created_at: "",
  updated_at: "",
  parts,
  deleted_parts: [],
});

const debts = (e: Expense) => Object.fromEntries(expenseDebts(IDS, e).map((d) => [`${d.from}>${d.to}`, d.amount]));

function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
}

test("who owes whom on an expense, worked out by hand", () => {
  expect(debts(expense({ a: 1000 }, { a: 334, b: 333, c: 333 }))).toEqual({ "b>a": 333, "c>a": 333 });
  // The payer isn't on it.
  expect(debts(expense({ a: 100 }, { b: 50, c: 50 }))).toEqual({ "b>a": 50, "c>a": 50 });
  expect(debts(expense({ a: 100 }, { a: 100 }))).toEqual({});
  expect(debts(expense({ a: 100 }, { b: 100 }))).toEqual({ "b>a": 100 });
  // Nothing is owed for a share of nothing.
  expect(debts(expense({ a: 100 }, { b: 100, c: 0 }))).toEqual({ "b>a": 100 });
  // b paid part and owes part: 30 of a's, less 20 that a owes b.
  expect(debts(expense({ a: 6000, b: 4000 }, { a: 5000, b: 5000 }))).toEqual({ "b>a": 1000 });
  expect(debts(expense({ a: 6000, b: 3000 }, { c: 4500, d: 4500 }))).toEqual({ "c>a": 3000, "d>a": 3000, "c>b": 1500, "d>b": 1500 });
  // A cent can't be divided.
  expect(debts(expense({ a: 1, b: 1 }, { c: 1, d: 1 }))).toEqual({ "c>a": 1, "d>b": 1 });
  // Whoever got the money back owes the others.
  expect(debts(expense({ a: 900 }, { a: 300, b: 300, c: 300 }, { kind: "income" }))).toEqual({ "a>b": 300, "a>c": 300 });
});

test("a bill that's split by item is like any other", () => {
  const bill = {
    items: [
      { id: null, name: "Soup", amount_cents: 1000, member_ids: ["a", "b", "c"] },
      { id: null, name: "Tea", amount_cents: 301, member_ids: ["b"] },
    ],
    tax_cents: 99,
    tip_cents: 0,
    discount_cents: 0,
  };
  const split = splitBill(bill);
  if (!split.ok) throw new Error(split.error);
  const shares = Object.fromEntries(split.shares.map((s) => [s.member_id, s.share_cents]));
  expect(debts(expense({ a: 1400 }, shares))).toEqual({ "b>a": shares.b, "c>a": shares.c });
  expect(shares.a + shares.b + shares.c).toBe(1400);
});

test("what's owed on an expense adds up exactly, whatever the order and however large", () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const next = random(seed);
    const ids = IDS.slice(0, 1 + next(5));
    const total = next(3) ? 1 + next(300) : 1 + next(1_000_000) * (next(2) ? 1 : 9_999_999);
    const divide = () => {
      const parts = allocate(
        total,
        ids.map((_, i) => next(4) + (i === 0 ? 1 : 0)),
      );
      return Object.fromEntries(ids.map((id, i) => [id, parts[i]]));
    };
    const paid = Object.fromEntries(Object.entries(divide()).filter(([, cents]) => cents > 0));
    const e = expense(paid, divide(), { kind: next(4) ? "expense" : "income" });
    const owed = expenseDebts(IDS, e);
    // Each pair once, and only in one direction.
    expect(new Set(owed.map((d) => [d.from, d.to].toSorted().join())).size).toBe(owed.length);
    expect(owed.every((d) => Number.isInteger(d.amount) && d.amount > 0 && d.from !== d.to)).toBe(true);
    // Paying all of it leaves nobody with anything open.
    for (const id of ids) {
      const paidBack = owed.reduce((sum, d) => sum + (d.from === id ? d.amount : d.to === id ? -d.amount : 0), 0);
      expect(balanceChange(e, id) + paidBack).toBe(0);
    }
    const shuffled = { ...e, payers: e.payers.toSorted(() => next(3) - 1), splits: e.splits.toSorted(() => next(3) - 1) };
    expect(expenseDebts(IDS, shuffled)).toEqual(owed);
    expect(expenseDebts(IDS, { ...e, payers: e.payers.toReversed(), splits: e.splits.toReversed() })).toEqual(owed);
  }
});

test("uneven cents of an equal split", () => {
  for (let total = 1; total <= 50; total++) {
    const split = computeSplits(
      total,
      "equal",
      ["a", "b", "c"].map((member_id) => ({ member_id, value: 0 })),
    );
    if (!split.ok) throw new Error(split.error);
    const shares = Object.fromEntries(split.shares.map((s) => [s.member_id, s.share_cents]));
    expect(expenseDebts(IDS, expense({ a: total }, shares)).reduce((sum, d) => sum + d.amount, 0)).toBe(total - shares.a);
  }
});

test("what a payment is for changes no balance, debt or statistic", () => {
  const expenses = [expense({ a: 1000 }, { a: 334, b: 333, c: 333 }, { id: "1" }), expense({ b: 700, c: 300 }, { a: 500, b: 500 }, { id: "2" })];
  const plain = [payment("b", "a", 400), payment("a", "c", 100)];
  const linked = [payment("b", "a", 400, [{ expense_id: "1", amount_cents: 333 }]), payment("a", "c", 100, [{ expense_id: "2", amount_cents: 100 }])];
  expect(memberStats(IDS, expenses, linked)).toEqual(memberStats(IDS, expenses, plain));
  expect(pairwiseDebts(expenses, linked)).toEqual(pairwiseDebts(expenses, plain));
  for (const simplify of [true, false]) expect(groupDebts(IDS, expenses, linked, simplify)).toEqual(groupDebts(IDS, expenses, plain, simplify));
});

test("payments count only between the two people they're from and to", () => {
  const e = expense({ a: 900 }, { a: 300, b: 300, c: 300 });
  const parts = (amount_cents: number) => [{ expense_id: "x", amount_cents }];
  const paid = (...payments: Payment[]) => debtsOn(IDS, e, coveredBy(payments)).map((d) => [d.from, d.covered]);
  expect(paid()).toEqual([
    ["b", 0],
    ["c", 0],
  ]);
  expect(paid(payment("b", "a", 100, parts(100)), payment("b", "a", 500, parts(150)), payment("a", "c", 50, parts(50)), payment("c", "a", 300))).toEqual([
    ["b", 250],
    ["c", 0],
  ]);
  // The expense was loaded before it was changed, or the payments after.
  expect(paid(payment("b", "a", 400, parts(400)))).toEqual([
    ["b", 300],
    ["c", 0],
  ]);
});

test("the open expenses between two people, oldest first", () => {
  const expenses = [
    expense({ a: 100 }, { b: 100 }, { id: "new", date: "2026-03-01" }),
    expense({ a: 100 }, { b: 100 }, { id: "paid", date: "2026-02-01" }),
    expense({ b: 100 }, { a: 100 }, { id: "other way", date: "2026-02-01" }),
    expense({ b: 100 }, { a: 50, b: 50 }, { id: "refund", kind: "income", date: "2026-02-02" }),
    expense({ a: 100 }, { b: 100 }, { id: "partly", date: "2026-01-15" }),
  ];
  const payments = [
    payment("b", "a", 100, [
      { expense_id: "paid", amount_cents: 100 },
      { expense_id: "partly", amount_cents: 0 },
    ]),
    payment("b", "a", 30, [{ expense_id: "partly", amount_cents: 30 }]),
  ];
  const open = (from: string, to: string) => openExpenses(IDS, expenses, payments, from, to).map((o) => [o.expense.id, o.open]);
  expect(open("b", "a")).toEqual([
    ["partly", 70],
    ["refund", 50],
    ["new", 100],
  ]);
  expect(open("a", "b")).toEqual([["other way", 100]]);
  expect(open("a", "a")).toEqual([]);
});

test("what's still owed counts every payment, whatever it was for", () => {
  // b paid a back without saying what for, and owes c.
  const expenses = [expense({ a: 1000 }, { b: 1000 }, { id: "dinner" }), expense({ c: 500 }, { b: 500 }, { id: "taxi" })];
  for (const simplify of [true, false]) {
    const owed = stillOwed(IDS, expenses, [payment("b", "a", 1000)], simplify);
    expect(owed("b", "a")).toBe(0);
    expect(owed("b", "c")).toBe(500);
    expect(owed("c", "b")).toBe(0);
  }
  // d owes b, so b owes less in all than a gets from b.
  const more = [...expenses, expense({ b: 1200 }, { d: 1200 }, { id: "boat" })];
  expect(stillOwed(IDS, more, [], true)("b", "a")).toBe(300);
  expect(stillOwed(IDS, more, [], false)("b", "a")).toBe(1000);
  const even = [...more, expense({ b: 900 }, { d: 900 }, { id: "tent" })];
  expect(stillOwed(IDS, even, [], true)("b", "a")).toBe(0);
});

test("what someone could have a reason to pay includes debts that go through others", () => {
  // b paid a what Balances said, for c's lunch and not for the dinner after it.
  const expenses = [expense({ c: 1000 }, { b: 1000 }, { id: "taxi" }), expense({ a: 1000 }, { c: 1000 }, { id: "lunch" }), expense({ a: 1000 }, { b: 1000 }, { id: "dinner" })];
  const payments = [payment("b", "a", 1000)];
  expect(stillOwed(IDS, expenses, payments, true)("b", "a")).toBe(0);
  expect(owedAtMost(IDS, expenses, payments, true, "b", "a")).toEqual({ cents: 1000, inAll: true });
  expect(owedAtMost(IDS, expenses, payments, false, "b", "a")).toEqual({ cents: 0, inAll: false });
  expect(owedAtMost(IDS, expenses, payments, false, "b", "c")).toEqual({ cents: 1000, inAll: false });
});

test("it's never less than the debt Balances shows, nor more than someone owes in all", () => {
  let [through, between] = [0, 0];
  for (let seed = 1; seed <= 500; seed++) {
    const next = random(seed);
    const other = (i: number) => IDS[(i + 1 + next(4)) % 5];
    const expenses = Array.from({ length: 1 + next(8) }, (_, n) => {
      const [i, a, b] = [next(5), 1 + next(900), 1 + next(900)];
      return expense({ [IDS[i]]: a + b }, { [IDS[i]]: a, [other(i)]: b }, { id: String(n), kind: next(5) ? "expense" : "income" });
    });
    const payments = Array.from({ length: next(5) }, () => {
      const i = next(5);
      return payment(IDS[i], other(i), 1 + next(900));
    });
    for (const simplify of [true, false]) {
      const { stats, debts } = groupDebts(IDS, expenses, payments, simplify);
      const own = stillOwed(IDS, expenses, payments, simplify);
      for (const from of IDS) {
        for (const to of IDS) {
          if (from === to) continue;
          const { cents, inAll } = owedAtMost(IDS, expenses, payments, simplify, from, to);
          const shown = debts.find((d) => d.from === from && d.to === to)?.amount ?? 0;
          expect(cents).toBeGreaterThanOrEqual(shown);
          expect(cents).toBeGreaterThanOrEqual(own(from, to));
          // Without simplified debts someone can owe one person more than in all, because others owe them.
          if (!simplify) expect({ cents, inAll }).toEqual({ cents: shown, inAll: false });
          else {
            const total = Math.max(0, -stats.get(from)!.net);
            expect(cents).toBeLessThanOrEqual(total);
            expect(inAll).toBe(cents === total);
            if (shown > own(from, to)) through++;
            if (shown < own(from, to)) between++;
          }
        }
      }
    }
  }
  // Both are really in there.
  expect(Math.min(through, between)).toBeGreaterThan(100);
});

test("an amount goes to the oldest expenses first, and the last one may only get part", () => {
  const chosen = ([500, 300, 200] as const).map((open, i) => ({ expense: expense({ a: open }, { b: open }, { id: String(i) }), open }));
  const parts = (amount: number) => spread(amount, chosen).map((p) => [p.expense_id, p.amount_cents]);
  expect(parts(1000)).toEqual([
    ["0", 500],
    ["1", 300],
    ["2", 200],
  ]);
  expect(parts(600)).toEqual([
    ["0", 500],
    ["1", 100],
  ]);
  expect(parts(1)).toEqual([["0", 1]]);
  // What's above them stays a payment that isn't for any.
  expect(parts(5000)).toEqual(parts(1000));
  for (const none of [0, -5, NaN]) expect(parts(none)).toEqual([]);
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed);
    const list = Array.from({ length: next(6) }, (_, i) => ({ expense: expense({ a: 1 }, { b: 1 }, { id: String(i) }), open: 1 + next(1000) }));
    const amount = next(3000);
    const spent = spread(amount, list);
    expect(spent.reduce((a, p) => a + p.amount_cents, 0)).toBe(
      Math.min(
        amount,
        list.reduce((a, o) => a + o.open, 0),
      ),
    );
    expect(spent.every((p) => p.amount_cents > 0 && p.amount_cents <= list[Number(p.expense_id)].open)).toBe(true);
  }
});
