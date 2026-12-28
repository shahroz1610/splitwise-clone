import { expect, test } from "bun:test";
import { sql, untilWaitingFor } from "../support/database";
import { expense, newGroup, newUser, payment } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben", "Zed"] });
  const patch = (name: string, body: unknown) => anna.send("PATCH", group.path(`/members/${group.people[name]}`), body);
  const remove = (name: string) => anna.send("DELETE", group.path(`/members/${group.people[name]}`));
  return { anna, group, p: group.people, patch, remove };
}

test("people with an open balance can't be archived until they settle up", async () => {
  const { group, p, patch } = await flat();
  await group.addExpense({ paidBy: p.Anna, among: [p.Anna, p.Ben], cents: 1000 });
  expect((await patch("Ben", { archived: true })).status).toBe(409);
  await group.addPayment(p.Ben, p.Anna, 500);
  expect((await patch("Ben", { archived: true })).status).toBe(200);
  expect((await group.state()).members.find((m) => m.id === p.Ben)!.archived).toBe(true);
});

test("people with history can't be deleted, people without can", async () => {
  const { group, p, remove } = await flat();
  await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
  expect((await remove("Ben")).status).toBe(409);
  expect((await remove("Zed")).status).toBe(200);
  expect((await group.state()).members.map((m) => m.name)).toEqual(["Anna", "Ben"]);
});

test("having paid part of an expense is history too", async () => {
  const { group, p, remove } = await flat();
  await group.addExpense({ paidBy: { [p.Anna]: 900, [p.Ben]: 100 }, among: [p.Anna] });
  expect((await remove("Ben")).status).toBe(409);
});

test("you can't remove yourself", async () => {
  const { group, patch, remove } = await flat();
  expect((await remove("Anna")).status).toBe(409);
  expect((await patch("Anna", { archived: true })).status).toBe(409);
  expect((await group.state()).viewer.member_id).toBe(group.people.Anna);
});

test("names are unique in a group, whatever the case", async () => {
  const { anna, group, patch } = await flat();
  expect((await anna.send("POST", group.path("/members"), { name: "bEN" })).status).toBe(409);
  expect((await patch("Zed", { name: "BEN" })).status).toBe(409);
  expect((await patch("Zed", { name: "Zoe" })).status).toBe(200);
  // The same name in another group is a different person.
  await newGroup(anna, { people: ["Ben"] });
});

test("someone deleted while an expense or payment with them is being saved is reported like someone who's gone", async () => {
  const { anna, group, p } = await flat();
  const mine = await group.addExpense({ paidBy: p.Anna, among: [p.Anna] });
  const paid = await group.addPayment(p.Ben, p.Anna, 100);
  const before = await group.state();
  for (const [method, path, body] of [
    ["POST", "/expenses", expense({ paidBy: p.Zed, among: [p.Anna] })],
    ["POST", "/expenses", expense({ paidBy: p.Anna, among: [p.Anna, p.Zed] })],
    ["PUT", `/expenses/${mine}`, expense({ paidBy: p.Anna, among: [p.Zed] })],
    ["POST", "/payments", payment(p.Zed, p.Anna)],
    ["PATCH", `/payments/${paid}`, payment(p.Ben, p.Zed)],
  ] as const) {
    const { reply } = await sql.begin(async (tx) => {
      await tx`delete from members where id = ${p.Zed}`;
      const reply = anna.send(method, group.path(path), body);
      await untilWaitingFor(tx);
      return { reply };
    });
    expect([(await reply).status, (await reply).data], `${method} ${path}`).toEqual([400, { error: "One of the selected people no longer exists." }]);
    // Back again for the next one.
    await sql`insert into members (id, group_id, name) values (${p.Zed}, ${group.id}, 'Zed')`;
  }
  const after = await group.state();
  expect([after.expenses, after.payments, after.activity]).toEqual([before.expenses, before.payments, before.activity]);
});

test("saving an expense and deleting someone on it can't end with a deadlock", async () => {
  const { anna, group, p, remove } = await flat();
  const id = await group.addExpense({ paidBy: p.Zed, among: [p.Zed] });
  const again = expense({ paidBy: p.Zed, among: [p.Zed], description: "Saved" });
  // Whoever started waiting first is the one Postgres cancels, so each time that's the app.
  const saved = await sql.begin(async (tx) => {
    await tx`select 1 from members where id = ${p.Zed} for update`;
    const reply = anna.send("PUT", group.path(`/expenses/${id}`), again);
    await untilWaitingFor(tx);
    // What deleting Zed does next: look for expenses they're on.
    await tx`select 1 from expense_payers where expense_id = ${id} for key share`;
    return { reply };
  });
  expect((await saved.reply).status).toBe(200);

  const removed = await sql.begin(async (tx) => {
    await tx`select 1 from expense_payers where expense_id = ${id} for update`;
    await tx`select 1 from expense_splits where expense_id = ${id} for update`;
    const reply = remove("Zed");
    await untilWaitingFor(tx);
    // What saving the expense does next: make sure Zed exists.
    await tx`select 1 from members where id = ${p.Zed} for key share`;
    return { reply };
  });
  expect((await removed.reply).status).toBe(409);
  expect((await group.state()).expenses).toMatchObject([{ description: "Saved", payers: [{ member_id: p.Zed }] }]);
});
