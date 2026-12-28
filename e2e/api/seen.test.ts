import { describe, expect, test } from "bun:test";
import { groupRows, sql } from "../support/database";
import { expense, newGroup, newUser, paidIn, payment, schedule } from "../support/fixtures";

// Someone changes what they saw a while ago, and somebody else has changed it since. Neither may be lost without anyone noticing.

async function flat() {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  await group.join(ben, "Ben");
  return { anna, ben, group, p: group.people };
}
type Flat = Awaited<ReturnType<typeof flat>>;

const KINDS = {
  "an expense": {
    method: "PUT",
    add: ({ group, p }: Flat) => group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 1000 }),
    path: "expenses",
    body: ({ p }: Flat, cents: number) => expense({ paidBy: p.Anna, among: [p.Ben], cents }),
    now: "“Dinner” — €50.00",
  },
  "a payment": {
    method: "PATCH",
    add: ({ group, p }: Flat) => group.addPayment(p.Ben, p.Anna, 1000),
    path: "payments",
    body: ({ p }: Flat, cents: number) => payment(p.Ben, p.Anna, cents),
    now: "Ben → Anna €50.00",
  },
  "a repeating expense": {
    method: "PUT",
    add: ({ group, p }: Flat) => group.addSchedule({ paidBy: p.Anna, among: [p.Ben], cents: 1000 }),
    path: "schedules",
    body: ({ p }: Flat, cents: number) => schedule({ paidBy: p.Anna, among: [p.Ben], cents, date: null }),
    now: "“Rent” — €50.00",
  },
} as const;

describe.each(Object.keys(KINDS) as (keyof typeof KINDS)[])("%s", (name) => {
  const { method, add, path, body, now } = KINDS[name];
  const setUp = async () => {
    const f = await flat();
    const id = await add(f);
    const latest = async () => (await f.group.state())[path].find((x) => x.id === id)!;
    const change = (user: Flat["anna"], cents: number, seen?: unknown) =>
      user.send(method, f.group.path(`/${path}/${id}`), { ...body(f, cents), ...(seen !== undefined && { seen }) });
    return { ...f, latest, change };
  };

  test("isn't changed from an older version than the one that's there, until whoever does it knows", async () => {
    const { anna, ben, group, latest, change } = await setUp();
    const { updated_at: seen } = await latest();
    expect((await change(ben, 5000, seen)).status).toBe(200);
    const before = await groupRows(group.id);
    const refused = await change(anna, 1200, seen);
    const { updated_at } = await latest();
    expect(refused).toMatchObject({ status: 409, data: { code: "changed_since", seen: updated_at, error: expect.stringContaining(`Now it's ${now}.`) } });
    expect(await groupRows(group.id)).toEqual(before);
    expect((await change(anna, 1200, refused.data.seen)).status).toBe(200);
    expect((await latest()).amount_cents).toBe(1200);
    // The amount says nothing about what else is different.
    const same = await change(ben, 1200, updated_at);
    expect(same).toMatchObject({ status: 409, data: { error: expect.stringMatching(/ €12\.00[^.]*, the same as here, but other things about it can be different, such as /) } });
    // And that one is new to Ben, who saw his own.
    expect((await change(ben, 1, updated_at)).status).toBe(409);
  });

  test("goes to one of two who change it at the same moment", async () => {
    const { anna, ben, latest, change } = await setUp();
    const { updated_at: seen } = await latest();
    const replies = await Promise.all([change(anna, 1100, seen), change(ben, 1200, seen)]);
    expect(replies.map((r) => r.status).toSorted()).toEqual([200, 409]);
    expect((await latest()).amount_cents).toBe(replies[0].status === 200 ? 1100 : 1200);
  });

  test("can still be changed by a page of an earlier version of the app, and nothing else than a version counts", async () => {
    const { anna, latest, change } = await setUp();
    expect((await change(anna, 1100)).status).toBe(200);
    expect((await change(anna, 1200)).status).toBe(200);
    for (const bad of ["x", 5, {}, "2026-01-01"]) expect((await change(anna, 1, bad)).status).toBe(400);
    expect((await latest()).amount_cents).toBe(1200);
  });
});

test("what the app does by itself isn't a change that someone has to know about", async () => {
  const { anna, group, p } = await flat();
  const expenseId = await group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 1000 });
  const paymentId = await group.addPayment(p.Ben, p.Anna, 1000, { [expenseId]: 1000 });
  const scheduleId = await group.addSchedule({ paidBy: p.Anna, among: [p.Ben] });
  const before = await group.state();
  // Less is open on the expense now, so the payment is for less of it. And another one was created from the schedule.
  await anna.must("PUT", group.path(`/expenses/${expenseId}`), expense({ paidBy: p.Anna, among: [p.Ben], cents: 400 }));
  await sql`update schedules set next_number = next_number + 1 where id = ${scheduleId}`;
  const after = await group.state();
  expect(after.payments[0].parts).toEqual([{ expense_id: expenseId, amount_cents: 400 }]);
  const paid = await anna.send("PATCH", group.path(`/payments/${paymentId}`), { ...payment(p.Ben, p.Anna, 900), seen: before.payments[0].updated_at });
  const repeats = await anna.send("PUT", group.path(`/schedules/${scheduleId}`), {
    ...schedule({ paidBy: p.Anna, among: [p.Ben], date: null }),
    seen: before.schedules[0].updated_at,
  });
  expect([paid.status, repeats.status]).toEqual([200, 200]);
});

test("one in another currency is refused the same way", async () => {
  const { anna, group, p } = await flat();
  const body = paidIn("USD", "0.5", expense({ paidBy: p.Anna, among: [p.Ben] }), { to: "EUR" });
  const { id } = await anna.must("POST", group.path("/expenses"), body);
  const [{ updated_at: seen }] = (await group.state()).expenses;
  await anna.must("PUT", group.path(`/expenses/${id}`), { ...body, seen });
  expect(await anna.send("PUT", group.path(`/expenses/${id}`), { ...body, seen })).toMatchObject({ status: 409, data: { code: "changed_since" } });
});

test("a default split isn't replaced by someone who saw another one", async () => {
  const { anna, ben, group, p } = await flat();
  const split = (value: number) => ({ split_type: "percent", entries: [p.Anna, p.Ben].map((member_id, i) => ({ member_id, value: i ? 100 - value : value })) });
  const set = (user: Flat["anna"], default_split: unknown, seen: unknown) => user.send("PATCH", group.path("/settings"), { default_split, seen });
  expect((await set(ben, split(60), null)).status).toBe(200);
  const refused = await set(anna, split(70), null);
  expect(refused).toMatchObject({ status: 409, data: { code: "changed_since", seen: split(60), error: expect.stringContaining("Now it's Anna 60%, Ben 40%.") } });
  expect((await group.state()).default_split).toEqual(split(60) as never);
  expect((await set(anna, split(70), refused.data.seen)).status).toBe(200);
  expect((await set(ben, null, split(70))).status).toBe(200);
  // Clearing it once more is fine, whatever they saw, and does nothing.
  const before = await groupRows(group.id);
  expect((await set(anna, null, split(60))).status).toBe(200);
  expect(await groupRows(group.id)).toEqual(before);
  expect((await set(ben, split(50), split(70))).data.error).toContain("Now it's equally between everyone. Save again");
});
