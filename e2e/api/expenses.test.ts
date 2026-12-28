import { describe, expect, test } from "bun:test";
import type { SplitType } from "../../src/lib/types";
import { expense, NO_SUCH_ID, newGroup, newUser, payment } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  return { anna, group, p: group.people };
}

describe("each way to split", () => {
  // What's typed next to Anna, Ben and Cleo, and what each should end up owing.
  const SPLITS: [split: SplitType, cents: number, typed: number[], shares: number[]][] = [
    ["equal", 1000, [0, 0, 0], [334, 333, 333]],
    ["exact", 1000, [5, 3.25, 1.75], [500, 325, 175]],
    ["percent", 1000, [50, 33.333, 16.667], [500, 333, 167]],
    ["shares", 1000, [2, 1, 0.5], [571, 286, 143]],
  ];

  test.each(SPLITS)("%s", async (split, cents, typed, shares) => {
    const { group, p } = await flat();
    const ids = [p.Anna, p.Ben, p.Cleo];
    const id = await group.addExpense({ paidBy: p.Ben, cents, split, among: Object.fromEntries(ids.map((m, i) => [m, typed[i]])) });

    const saved = (await group.state()).expenses.find((e) => e.id === id)!;
    expect(saved).toMatchObject({ amount_cents: cents, split_type: split, payers: [{ member_id: p.Ben, paid_cents: cents }] });
    const byPerson = new Map(saved.splits.map((s) => [s.member_id, s]));
    // Leftover cents may go to anyone on a tie, so compare equal shares as a set.
    const got = ids.map((m) => byPerson.get(m)!.share_cents);
    if (split === "equal") expect(got.toSorted()).toEqual(shares.toSorted());
    else {
      expect(got).toEqual(shares);
      // Kept, so the form can be opened again with what was typed.
      expect(ids.map((m) => byPerson.get(m)!.input_value)).toEqual(typed);
    }
    expect(got.reduce((a, b) => a + b)).toBe(cents);
  });

  const BAD: [name: string, split: SplitType, typed: [number, number]][] = [
    ["exact amounts below the total", "exact", [5, 4.99]],
    ["exact amounts above the total", "exact", [5, 5.01]],
    ["percentages below 100", "percent", [50, 40]],
    ["no shares at all", "shares", [0, 0]],
    ["a negative amount", "exact", [11, -1]],
  ];
  test.each(BAD)("refuses %s", async (_name, split, [a, b]) => {
    const { anna, group, p } = await flat();
    const reply = await anna.send("POST", group.path("/expenses"), expense({ paidBy: p.Anna, split, among: { [p.Anna]: a, [p.Ben]: b } }));
    expect(reply.status).toBe(400);
    expect((await group.state()).expenses).toEqual([]);
  });
});

describe("expenses", () => {
  test("can be edited, replacing the old split", async () => {
    const { anna, group, p } = await flat();
    const id = await group.addExpense({ paidBy: p.Anna, among: [p.Anna, p.Ben], cents: 1000 });
    await anna.must("PUT", group.path(`/expenses/${id}`), expense({ paidBy: p.Ben, among: { [p.Cleo]: 30 }, cents: 3000, split: "exact", description: "Taxi" }));

    const { expenses, activity } = await group.state();
    expect(expenses).toHaveLength(1);
    expect(expenses[0]).toMatchObject({ id, description: "Taxi", amount_cents: 3000, payers: [{ member_id: p.Ben, paid_cents: 3000 }] });
    expect(expenses[0].splits).toEqual([{ member_id: p.Cleo, share_cents: 3000, input_value: 30 }]);
    expect(activity[0]).toMatchObject({ kind: "expense_updated", actor_name: "Anna", message: "Updated “Taxi” — $30.00 paid by Ben" });
  });

  test("can be deleted once", async () => {
    const { anna, group, p } = await flat();
    const id = await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    expect((await group.state()).expenses).toEqual([]);
    expect((await anna.send("DELETE", group.path(`/expenses/${id}`))).status).toBe(404);
  });

  test.each([NO_SUCH_ID, "zzz"])("editing the missing expense %s is a 404", async (id) => {
    const { anna, group, p } = await flat();
    expect((await anna.send("PUT", group.path(`/expenses/${id}`), expense({ paidBy: p.Anna, among: [p.Anna] }))).status).toBe(404);
  });
});

describe("several payers", () => {
  test("are saved with what each paid, replaced by an edit, and named in the activity", async () => {
    const { anna, group, p } = await flat();
    const among = [p.Anna, p.Ben, p.Cleo];
    const id = await group.addExpense({ paidBy: { [p.Ben]: 1000, [p.Anna]: 5000 }, among, cents: 6000 });
    const first = await group.state();
    expect(first.expenses[0].payers).toEqual([
      { member_id: p.Anna, paid_cents: 5000 },
      { member_id: p.Ben, paid_cents: 1000 },
    ]);
    expect(first.activity[0].message).toBe("Added “Dinner” — $60.00 paid by Ben and Anna");

    await anna.must("PUT", group.path(`/expenses/${id}`), expense({ paidBy: { [p.Cleo]: 5999, [p.Ben]: 1 }, among, cents: 6000 }));
    expect((await group.state()).expenses[0].payers).toEqual([
      { member_id: p.Cleo, paid_cents: 5999 },
      { member_id: p.Ben, paid_cents: 1 },
    ]);
  });

  test("have to add up to the total, and a refused edit changes nothing", async () => {
    const { anna, group, p } = await flat();
    const id = await group.addExpense({ paidBy: { [p.Anna]: 400, [p.Ben]: 600 }, among: [p.Cleo] });
    const before = await group.state();
    const good = expense({ paidBy: p.Anna, among: [p.Cleo] });
    const paid = (...cents: unknown[]) => cents.map((paid_cents, i) => ({ member_id: [p.Anna, p.Ben, p.Cleo][i], paid_cents }));
    for (const payers of [
      paid(400, 599),
      paid(400, 601),
      paid(1000, 0),
      paid(1100, -100),
      paid(999.5, 0.5),
      paid("abc", 1000),
      paid(null, 1000),
      paid(1000, undefined),
      [...paid(500), ...paid(500)],
      [{ member_id: NO_SUCH_ID, paid_cents: 1000 }],
      [{ paid_cents: 1000 }],
      [null],
      [],
      {},
      p.Anna,
      undefined,
    ]) {
      for (const [method, path] of [
        ["PUT", `/expenses/${id}`],
        ["POST", "/expenses"],
      ]) {
        const reply = await anna.send(method, group.path(path), { ...good, payers });
        expect(reply.status, `${method} ${JSON.stringify(payers)}: ${reply.text}`).toBe(400);
      }
    }
    expect(await group.state()).toEqual(before);
  });
});

describe("money back", () => {
  test("is saved as income, says so in the activity, and can be turned into an expense and back", async () => {
    const { anna, group, p } = await flat();
    const id = await group.addExpense({ kind: "income", paidBy: { [p.Anna]: 600, [p.Ben]: 400 }, among: [p.Cleo], description: "Deposit" });
    expect((await group.state()).expenses).toMatchObject([{ id, kind: "income", amount_cents: 1000 }]);
    await anna.must("PUT", group.path(`/expenses/${id}`), expense({ paidBy: p.Anna, among: [p.Cleo], description: "Deposit" }));
    expect((await group.state()).expenses).toMatchObject([{ id, kind: "expense" }]);
    await anna.must("PUT", group.path(`/expenses/${id}`), expense({ kind: "income", paidBy: p.Anna, among: [p.Cleo], description: "Deposit" }));
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    expect((await group.state()).activity.slice(0, 4).map((a) => a.message)).toEqual([
      "Deleted money back “Deposit” — $10.00",
      "Updated money back “Deposit” — $10.00 received by Anna",
      "Updated “Deposit” — $10.00 paid by Anna",
      "Added money back “Deposit” — $10.00 received by Anna and Ben",
    ]);
  });

  test("has to be chosen, and positive", async () => {
    const { anna, group, p } = await flat();
    const good = expense({ paidBy: p.Anna, among: [p.Ben] });
    for (const bad of [{ kind: undefined }, { kind: "refund" }, { kind: null }, { kind: ["income"] }, { kind: "income", amount_cents: -1000 }, { kind: "income", payers: [] }]) {
      expect((await anna.send("POST", group.path("/expenses"), { ...good, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await group.state()).expenses).toEqual([]);
  });
});

describe("payments", () => {
  test("can be recorded and deleted", async () => {
    const { anna, group, p } = await flat();
    const id = await group.addPayment(p.Ben, p.Anna, 1234);
    expect((await group.state()).payments).toMatchObject([{ id, from_member: p.Ben, to_member: p.Anna, amount_cents: 1234 }]);
    await anna.must("DELETE", group.path(`/payments/${id}`));
    expect((await group.state()).payments).toEqual([]);
  });

  test("need two different people and a whole number of cents", async () => {
    const { anna, group, p } = await flat();
    for (const body of [payment(p.Anna, p.Anna), payment(p.Anna, p.Ben, 0), payment(p.Anna, p.Ben, -5), payment(p.Anna, p.Ben, 1.5)]) {
      expect((await anna.send("POST", group.path("/payments"), body)).status).toBe(400);
    }
    expect((await group.state()).payments).toEqual([]);
  });

  test("can be edited: people, amount, date and note", async () => {
    const { anna, group, p } = await flat();
    const [id, other] = [await group.addPayment(p.Ben, p.Anna, 1234), await group.addPayment(p.Ben, p.Anna, 1)];
    await anna.must("PATCH", group.path(`/payments/${id}`), { from_member: p.Anna, to_member: p.Cleo, amount_cents: 2000, payment_date: "2026-05-31", note: " Cash " });

    const { payments, activity } = await group.state();
    expect(payments).toHaveLength(2);
    expect(payments.find((x) => x.id === id)).toMatchObject({ from_member: p.Anna, to_member: p.Cleo, amount_cents: 2000, payment_date: "2026-05-31", note: "Cash" });
    expect(payments.find((x) => x.id === other)).toMatchObject({ from_member: p.Ben, to_member: p.Anna, amount_cents: 1 });
    expect(activity[0]).toMatchObject({ kind: "payment_updated", actor_name: "Anna", message: "Updated payment: Anna → Cleo $20.00", amount_cents: 2000 });
  });

  test("an edit has to pass the same checks, and a refused one changes nothing", async () => {
    const { anna, group, p } = await flat();
    const id = await group.addPayment(p.Ben, p.Anna, 1234);
    const before = await group.state();
    const good = payment(p.Anna, p.Ben);
    for (const body of [
      payment(p.Anna, p.Anna),
      payment(p.Anna, p.Ben, 0),
      payment(p.Anna, NO_SUCH_ID),
      { ...good, payment_date: "soon" },
      { ...good, note: "x".repeat(301) },
      {},
    ]) {
      expect((await anna.send("PATCH", group.path(`/payments/${id}`), body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await group.state()).toEqual(before);
  });

  test.each([NO_SUCH_ID, "zzz"])("editing the missing payment %s is a 404", async (id) => {
    const { anna, group, p } = await flat();
    expect((await anna.send("PATCH", group.path(`/payments/${id}`), payment(p.Anna, p.Ben))).status).toBe(404);
    expect((await group.state()).payments).toEqual([]);
  });
});
