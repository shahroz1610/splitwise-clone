import { expect, test } from "bun:test";
import { memberStats } from "../../src/lib/balances";
import type { GroupSummary } from "../../src/lib/types";
import { sql } from "../support/database";
import { type Group, newGroup, newUser, type User } from "../support/fixtures";

const listed = async (user: User, group: Group) => ((await user.must("GET", "/api/groups")).groups as GroupSummary[]).find((g) => g.id === group.id)!.net_cents;

test("the group list and the group page agree on a balance worked out by hand", async () => {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  await group.join(ben, "Ben");
  const { Anna, Ben, Cleo } = group.people;
  await group.addExpense({ paidBy: Anna, among: [Anna, Ben, Cleo], cents: 9000 }); // Anna is owed 30 by each
  await group.addExpense({ paidBy: Ben, among: { [Anna]: 10, [Cleo]: 10 }, cents: 2000, split: "exact" });
  await group.addExpense({ paidBy: { [Anna]: 1000, [Ben]: 200 }, among: { [Anna]: 5, [Ben]: 7 }, cents: 1200, split: "exact" });
  // Ben got 9 back for everyone, so he owes each of the others 3 of it.
  await group.addExpense({ kind: "income", paidBy: Ben, among: [Anna, Ben, Cleo], cents: 900 });
  await group.addPayment(Ben, Anna, 500);

  const { members, expenses, payments } = await group.state();
  const nets = [
    ...memberStats(
      members.map((m) => m.id),
      expenses,
      payments,
    ),
  ].map(([id, s]) => [id, s.net]);
  expect(Object.fromEntries(nets)).toEqual({ [Anna]: 9000 - 3000 - 1000 + 1000 - 500 + 300 - 500, [Ben]: 2000 - 3000 + 200 - 700 - 600 + 500, [Cleo]: -3000 - 1000 + 300 });
  expect(await listed(anna, group)).toBe(5300);
  expect(await listed(ben, group)).toBe(-1600);
});

// PostgREST answers with at most 1,000 rows, so anything longer has to be read in pages.
test("nothing is lost past 1,000 expenses and payments", async () => {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  await group.join(ben, "Ben");
  const { Anna, Ben, Cleo } = group.people;
  const people = sql.array([Anna, Ben, Cleo], "uuid");
  await sql`
    select save_expense(${group.id}, null, case when i % 5 = 0 then 'income' else 'expense' end, 'Bulk ' || i, amount,
      case when i % 4 = 0
        then jsonb_build_array(
          jsonb_build_object('member_id', (${people})[1 + i % 3], 'paid_cents', amount - 40),
          jsonb_build_object('member_id', (${people})[1 + (i + 1) % 3], 'paid_cents', 40))
        else jsonb_build_array(jsonb_build_object('member_id', (${people})[1 + i % 3], 'paid_cents', amount)) end, 'food', 'exact', date '2020-01-01' + i % 50, null,
      jsonb_build_array(
        jsonb_build_object('member_id', ${Anna}::uuid, 'share_cents', amount / 3),
        jsonb_build_object('member_id', ${Ben}::uuid, 'share_cents', amount / 4),
        jsonb_build_object('member_id', ${Cleo}::uuid, 'share_cents', amount - amount / 3 - amount / 4)))
    from (select i, 100 + (i * 7919) % 50000 as amount from generate_series(1, 2350) i) rows`;
  await sql`
    insert into payments (group_id, from_member, to_member, amount_cents)
    select ${group.id}, (${people})[1 + i % 3], (${people})[1 + (i + 1) % 3], (i * 31) % 900 + 1 from generate_series(1, 1205) i`;

  const { members, expenses, payments } = await group.state();
  expect(new Set(expenses.map((e) => e.id)).size).toBe(2350);
  expect(new Set(payments.map((p) => p.id)).size).toBe(1205);
  const dates = expenses.map((e) => e.expense_date);
  expect(dates).toEqual(dates.toSorted().reverse());

  const stats = memberStats(
    members.map((m) => m.id),
    expenses,
    payments,
  );
  expect([...stats.values()].reduce((sum, s) => sum + s.net, 0)).toBe(0);
  for (const [user, id] of [
    [anna, Anna],
    [ben, Ben],
  ] as const) {
    // Worked out separately, straight from the tables.
    const [{ net }] = await sql`
      select ((select sum(case kind when 'income' then -paid_cents else paid_cents end) from expense_payers join expenses on id = expense_id where member_id = ${id})
            - (select sum(case kind when 'income' then -share_cents else share_cents end) from expense_splits join expenses on id = expense_id where member_id = ${id})
            + (select sum(amount_cents) from payments where from_member = ${id}) - (select sum(amount_cents) from payments where to_member = ${id}))::int as net`;
    expect(net).not.toBe(0);
    expect(stats.get(id)!.net).toBe(net);
    expect(await listed(user, group)).toBe(net);
  }
});
