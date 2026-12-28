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
    expect(saved).toMatchObject({ amount_cents: cents, split_type: split, paid_by: p.Ben });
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
    expect(expenses[0]).toMatchObject({ id, description: "Taxi", amount_cents: 3000, paid_by: p.Ben });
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
