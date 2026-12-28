import { describe, expect, test } from "bun:test";
import { expenseDebts, groupDebts } from "../../src/lib/balances";
import type { Expense, GroupSummary } from "../../src/lib/types";
import { groupRows, sql, untilWaitingFor } from "../support/database";
import { expense, type Group, NO_SUCH_ID, newGroup, newUser, payment, stack } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  const { Anna, Ben, Cleo } = group.people;
  /** An expense that Anna paid, of which Ben has this share. */
  const owedByBen = (cents: number, description = "Dinner") => group.addExpense({ paidBy: Anna, among: [Ben], cents, description });
  const change = (id: string, e: Parameters<typeof expense>[0]) => anna.must("PUT", group.path(`/expenses/${id}`), expense(e));
  const remove = (path: string) => anna.must("DELETE", group.path(path));
  /** Undo the last deletion. */
  const restore = async () => {
    const { id } = (await group.state()).activity.find((a) => a.can_restore)!;
    expect(await anna.must("POST", group.path(`/activity/${id}/restore`))).toEqual({ restored: true });
  };
  /** What each payment is for, by payment id. */
  const parts = async () => Object.fromEntries((await group.state()).payments.map((p) => [p.id, Object.fromEntries(p.parts.map((x) => [x.expense_id, x.amount_cents]))] as const));
  /** The latest entries of the activity, the newest first. */
  const said = async (n: number) => (await group.state()).activity.slice(0, n).map((a) => a.message);
  return { anna, group, Anna, Ben, Cleo, owedByBen, change, remove, restore, parts, said };
}

/** No more is paid on anything than is owed, and no payment is for more than it is. Worked out by the app, not the database. */
async function expectRight(group: Group) {
  const { members, expenses, payments } = await group.state();
  const ids = members.map((m) => m.id);
  const paid = new Map<string, number>();
  for (const p of payments) {
    expect(p.parts.reduce((sum, x) => sum + x.amount_cents, 0)).toBeLessThanOrEqual(p.amount_cents);
    for (const x of p.parts) {
      const key = [x.expense_id, p.from_member, p.to_member].join();
      paid.set(key, (paid.get(key) ?? 0) + x.amount_cents);
    }
  }
  const owed = new Map(expenses.flatMap((e) => expenseDebts(ids, e).map((d) => [[e.id, d.from, d.to].join(), d.amount] as const)));
  for (const [key, cents] of paid) expect(cents, key).toBeLessThanOrEqual(owed.get(key) ?? 0);
}

/** The API of the database, the way the app version before this one used it for payments. */
async function rest(method: string, path: string, body: object) {
  const res = await fetch(`${stack.apiUrl}/rest/v1/${path}`, {
    method,
    headers: { apikey: stack.serviceRoleKey, authorization: `Bearer ${stack.serviceRoleKey}`, "content-type": "application/json", prefer: "return=representation" },
    body: JSON.stringify(body),
  });
  expect(res.ok, await res.clone().text()).toBe(true);
  return res.json();
}

test("a payment says what it's for, and that changes no balance", async () => {
  const [one, other] = [await flat(), await flat()];
  const nets = async ({ anna }: typeof one) => ((await anna.must("GET", "/api/groups")).groups as GroupSummary[])[0].net_cents;
  const results = [];
  for (const [i, f] of [one, other].entries()) {
    const { group, Anna, Ben, Cleo } = f;
    const dinner = await group.addExpense({ paidBy: Anna, among: [Anna, Ben, Cleo], cents: 1000 });
    const taxi = await group.addExpense({ paidBy: { [Anna]: 700, [Cleo]: 301 }, among: [Ben, Cleo], cents: 1001, description: "Taxi" });
    const id = await group.addPayment(Ben, Anna, 600, i ? undefined : { [dinner]: 333, [taxi]: 200 });
    const { members, expenses, payments } = await group.state();
    if (!i) {
      expect(payments).toMatchObject([
        {
          id,
          amount_cents: 600,
          parts: [
            { expense_id: dinner, amount_cents: 333 },
            { expense_id: taxi, amount_cents: 200 },
          ],
          deleted_parts: [],
        },
      ]);
      expect(await f.said(1)).toEqual(["Ben paid Anna $6.00 for “Dinner” and “Taxi”"]);
    } else {
      expect(payments).toMatchObject([{ parts: [], deleted_parts: [] }]);
      expect(await f.said(1)).toEqual(["Ben paid Anna $6.00"]);
    }
    const names = new Map(members.map((m) => [m.id, m.name]));
    const debts = [true, false].map((simplify) =>
      groupDebts(
        members.map((m) => m.id),
        expenses,
        payments,
        simplify,
      ),
    );
    const byName = [...debts[0].stats].map(([id, stats]) => [names.get(id), stats]);
    results.push({ net: await nets(f), byName, debts: debts.map((d) => d.debts.map((x) => [names.get(x.from), names.get(x.to), x.amount])) });
  }
  expect(results[0]).toEqual(results[1]);

  // And in the very same group, before and after saying it.
  const { anna, group, Anna, Ben } = other;
  const [before, stateBefore] = [await nets(other), await group.state()];
  const [p] = stateBefore.payments;
  const dinner = stateBefore.expenses.find((e) => e.description === "Dinner")!.id;
  await anna.must("PATCH", group.path(`/payments/${p.id}`), payment(Ben, Anna, 600, { [dinner]: 333 }));
  const after = await group.state();
  expect(after.payments[0].parts).toHaveLength(1);
  expect(await nets(other)).toBe(before);
  const ids = after.members.map((m) => m.id);
  for (const simplify of [true, false]) {
    expect(groupDebts(ids, after.expenses, after.payments, simplify)).toEqual(groupDebts(ids, stateBefore.expenses, stateBefore.payments, simplify));
  }
});

test("the database and the app agree on who owes whom on an expense, to the cent", async () => {
  const { group } = await flat();
  for (const name of ["Dan", "Eve"]) await group.owner.must("POST", group.path("/members"), { name });
  // Several payers, people who paid and share, all sizes, and rows in any order.
  await sql`
    with people as (select array_agg(id order by random()) as ids from members where group_id = ${group.id}),
         planned as (select n, ids, case when n % 3 = 0 then 1 + (n * 7919) % 200 else (1 + (n * 104729::bigint) % 9999991) * case when n % 5 = 0 then 999983 else 1 end end as cents,
                            n % 5 + 1 as payers, (n / 5) % 5 + 1 as sharing from people, generate_series(1, 400) n)
    select save_expense(${group.id}, null, case when n % 4 = 0 then 'income' else 'expense' end, 'Random ' || n, cents,
      (select jsonb_agg(p order by random()) from (select jsonb_build_object('member_id', ids[(n + i) % 5 + 1], 'paid_cents', cents / payers + case when i = 0 then cents % payers else 0 end) as p
                                                     from generate_series(0, payers - 1) i where cents >= payers or i = 0) as x),
      'food', 'exact', '2026-01-01', null,
      (select jsonb_agg(s order by random()) from (select jsonb_build_object('member_id', ids[(n / 7 + i) % 5 + 1], 'share_cents', cents / (sharing + 1) * case when i = 0 then 0 else 1 end
                                                                               + case when i = 0 then cents - cents / (sharing + 1) * (sharing - 1) else 0 end) as s
                                                     from generate_series(0, sharing - 1) i) as x))
      from planned where cents >= payers`;
  const { members, expenses } = await group.state();
  expect(expenses.length).toBeGreaterThan(390);
  const listed = (debts: { from: string; to: string; amount: number }[]) => debts.map((d) => `${d.from}>${d.to} ${d.amount}`).toSorted();
  const rows: { id: string; from_member: string; to_member: string; amount_cents: string }[] =
    await sql`select e.id, d.* from expenses e, expense_debts(e.id) d where e.group_id = ${group.id}`;
  const byId = Map.groupBy(rows, (r) => r.id);
  const ids = members.map((m) => m.id);
  let several = 0;
  for (const e of expenses) {
    const own = listed((byId.get(e.id) ?? []).map((r) => ({ from: r.from_member, to: r.to_member, amount: Number(r.amount_cents) })));
    expect(own, e.description).toEqual(listed(expenseDebts(ids, e as Expense)));
    if (own.length > 4) several++;
  }
  expect(several).toBeGreaterThan(50);
});

test("a payment can't be for more than it is, or than what's open, or for something else than what's owed", async () => {
  const { anna, group, Anna, Ben, Cleo, owedByBen, remove } = await flat();
  const dinner = await owedByBen(1000);
  const gone = await owedByBen(1000, "Gone");
  await remove(`/expenses/${gone}`);
  const deposit = await group.addExpense({ kind: "income", paidBy: Ben, among: [Anna], cents: 500, description: "Deposit" });
  await group.addPayment(Ben, Anna, 400, { [dinner]: 400 });
  const before = await groupRows(group.id);
  const plain = await group.addPayment(Ben, Anna, 5000);
  const withPlain = await groupRows(group.id);
  const send = (body: object, id?: string) => anna.send(id ? "PATCH" : "POST", group.path(id ? `/payments/${id}` : "/payments"), body);
  for (const [status, body] of [
    [409, payment(Ben, Anna, 5000, { [dinner]: 601 })],
    [400, payment(Ben, Anna, 500, { [dinner]: 501 })],
    [400, payment(Ben, Anna, 700, { [dinner]: 600, [deposit]: 101 })],
    [409, payment(Anna, Ben, 100, { [dinner]: 100 })],
    [409, payment(Cleo, Anna, 100, { [dinner]: 100 })],
    [409, payment(Ben, Cleo, 100, { [dinner]: 100 })],
    [409, payment(Ben, Anna, 100, { [gone]: 100 })],
    [400, payment(Ben, Anna, 100, { [NO_SUCH_ID]: 100 })],
    [400, payment(Ben, Anna, 100, { nonsense: 100 })],
    [400, payment(Ben, Anna, 100, { [dinner]: 0 })],
    [400, payment(Ben, Anna, 100, { [dinner]: -5 })],
    [400, payment(Ben, Anna, 100, { [dinner]: 1.5 })],
    [400, { ...payment(Ben, Anna, 100), parts: "all" }],
    [400, { ...payment(Ben, Anna, 100), parts: null }],
    [400, { ...payment(Ben, Anna, 100), parts: [null] }],
    [400, { ...payment(Ben, Anna, 100), parts: Array(2).fill({ expense_id: dinner, amount_cents: 1 }) }],
    [400, { ...payment(Ben, Anna, 100), parts: Array(501).fill({ expense_id: dinner, amount_cents: 1 }) }],
  ] as const) {
    for (const id of [undefined, plain]) {
      const reply = await send(body, id);
      expect(reply.status, `${JSON.stringify(body)}: ${reply.text}`).toBe(status);
    }
  }
  expect(await groupRows(group.id)).toEqual(withPlain);
  await sql`delete from activity where payment_id = ${plain}`;
  await sql`delete from payments where id = ${plain}`;
  expect(await groupRows(group.id)).toEqual(before);
  // What's left of it is fine, and so is money back the other way round.
  await group.addPayment(Ben, Anna, 5000, { [dinner]: 600 });
  await group.addPayment(Ben, Anna, 500, { [deposit]: 500 });
  await expectRight(group);

  // Nor straight into the table, whoever does it.
  const into = (paymentId: string, expenseId: string, cents: number) =>
    sql`insert into payment_parts (group_id, payment_id, expense_id, amount_cents) values (${group.id}, ${paymentId}, ${expenseId}, ${cents})`.then(
      () => "accepted",
      (err: { message: string }) => err.message,
    );
  const taxi = await owedByBen(300, "Taxi");
  const id = await group.addPayment(Ben, Anna, 200);
  expect(await into(id, taxi, 201)).toContain("can cover 200 of expense");
  expect(await into(id, dinner, 1)).toContain("can cover 0 of expense");
  expect(await into(id, taxi, 200)).toBe("accepted");
  const raising = sql`update payment_parts set amount_cents = 201 where payment_id = ${id}`;
  expect(await raising.then(String, (err: Error) => err.message)).toContain("can cover 200 of expense");
});

describe("changing a payment", () => {
  test("replaces what it's for, or leaves it alone if nothing is said about it", async () => {
    const { anna, group, Anna, Ben, owedByBen, parts, said } = await flat();
    const [dinner, taxi] = [await owedByBen(1000), await owedByBen(500, "Taxi")];
    const id = await group.addPayment(Ben, Anna, 1000, { [dinner]: 1000 });
    const save = (body: object) => anna.must("PATCH", group.path(`/payments/${id}`), body);
    await save({ ...payment(Ben, Anna, 1000), note: "Cash" });
    expect(await parts()).toEqual({ [id]: { [dinner]: 1000 } });
    expect(await said(1)).toEqual(["Updated payment: Ben → Anna $10.00 for “Dinner”"]);
    // Its own part doesn't stand in the way.
    await save(payment(Ben, Anna, 1500, { [dinner]: 1000, [taxi]: 500 }));
    expect(await parts()).toEqual({ [id]: { [dinner]: 1000, [taxi]: 500 } });
    await save(payment(Ben, Anna, 1500, { [taxi]: 500 }));
    expect(await parts()).toEqual({ [id]: { [taxi]: 500 } });
    expect(await said(2)).toEqual(["Updated payment: Ben → Anna $15.00 for “Taxi”, no longer for “Dinner”", "Updated payment: Ben → Anna $15.00 for “Dinner” and “Taxi”"]);
    await save(payment(Ben, Anna, 1500, {}));
    expect(await parts()).toEqual({ [id]: {} });
    expect(await said(1)).toEqual(["Updated payment: Ben → Anna $15.00, no longer for “Taxi”"]);
  });

  test("names what was restored while the form was open and isn't kept", async () => {
    const { anna, group, Anna, Ben, owedByBen, remove, restore, parts, said } = await flat();
    const [dinner, taxi, tea, cake] = [await owedByBen(1000), await owedByBen(500, "Taxi"), await owedByBen(100, "Tea"), await owedByBen(100, "Cake")];
    const id = await group.addPayment(Ben, Anna, 1700, { [dinner]: 1000, [tea]: 100, [cake]: 100 });
    await remove(`/expenses/${dinner}`);
    // The form is opened here, and doesn't know that the dinner comes back.
    await restore();
    await anna.must("PATCH", group.path(`/payments/${id}`), payment(Ben, Anna, 1700, { [taxi]: 500, [tea]: 100, [cake]: 100 }));
    expect(await parts()).toEqual({ [id]: { [taxi]: 500, [tea]: 100, [cake]: 100 } });
    expect(await said(1)).toEqual(["Updated payment: Ben → Anna $17.00 for “Taxi” and 2 others, no longer for “Dinner”"]);
  });

  test("by an app version that doesn't know about this keeps it right, and says what changed", async () => {
    const { group, Anna, Ben, Cleo, owedByBen, parts, said } = await flat();
    const [dinner, taxi] = [await owedByBen(1000), await owedByBen(500, "Taxi")];
    const id = await group.addPayment(Ben, Anna, 1500, { [dinner]: 1000, [taxi]: 500 });
    const patch = (values: object) => rest("PATCH", `payments?group_id=eq.${group.id}&id=eq.${id}&deleted_at=is.null&select=id`, values);
    const values = { from_member: Ben, to_member: Anna, amount_cents: 1500, payment_date: "2026-06-02", note: "Cash" };
    expect(await patch(values)).toEqual([{ id }]);
    expect(await parts()).toEqual({ [id]: { [dinner]: 1000, [taxi]: 500 } });
    // They're from the same day, so the one that was added last gives way first.
    await patch({ ...values, amount_cents: 1200 });
    expect(await parts()).toEqual({ [id]: { [dinner]: 1000, [taxi]: 200 } });
    expect(await said(1)).toEqual(["The payment Ben → Anna of 12.00 USD now covers 2.00 USD of “Taxi”, not 5.00 USD"]);
    await patch({ ...values, amount_cents: 900 });
    expect(await parts()).toEqual({ [id]: { [dinner]: 900 } });
    expect((await said(2)).toSorted()).toEqual([
      "The payment Ben → Anna of 9.00 USD no longer covers “Taxi” (2.00 USD)",
      "The payment Ben → Anna of 9.00 USD now covers 9.00 USD of “Dinner”, not 10.00 USD",
    ]);
    // Cleo owes nothing on it, and what Ben paid isn't hers.
    await patch({ ...values, from_member: Cleo });
    expect(await parts()).toEqual({ [id]: {} });
    expect(await said(1)).toEqual(["The payment Cleo → Anna of 15.00 USD no longer covers “Dinner” (9.00 USD)"]);
    const [added] = await rest("POST", "payments?select=id", { ...values, group_id: group.id });
    expect(await parts()).toMatchObject({ [added.id]: {} });
  });
});

describe("changing an expense", () => {
  test("lowers what payments are for to what's still owed, the newest first, and says so", async () => {
    const { group, Anna, Ben, Cleo, owedByBen, change, parts, said } = await flat();
    const dinner = await owedByBen(1000);
    const [first, second] = [await group.addPayment(Ben, Anna, 700, { [dinner]: 700 }), await group.addPayment(Ben, Anna, 300, { [dinner]: 300 })];
    const cents = async () => {
      await expectRight(group);
      const p = await parts();
      return [p[first][dinner] ?? 0, p[second][dinner] ?? 0];
    };
    await change(dinner, { paidBy: Anna, among: [Ben], cents: 1200 });
    expect(await cents()).toEqual([700, 300]);
    await change(dinner, { paidBy: Anna, among: [Ben], cents: 900 });
    expect(await cents()).toEqual([700, 200]);
    expect(await said(2)).toEqual(["The payment Ben → Anna of 3.00 USD now covers 2.00 USD of “Dinner”, not 3.00 USD", "Updated “Dinner” — $9.00 paid by Anna"]);
    await change(dinner, { paidBy: Anna, among: [Anna, Ben], cents: 900 });
    expect(await cents()).toEqual([450, 0]);
    expect((await group.state()).activity[1]).toMatchObject({
      kind: "payment_covers_less",
      message: "The payment Ben → Anna of 3.00 USD no longer covers “Dinner” (2.00 USD)",
      actor_name: "Anna",
    });
    // Making it larger again doesn't bring anything back by itself.
    await change(dinner, { paidBy: Anna, among: [Ben], cents: 1000 });
    expect(await cents()).toEqual([450, 0]);
    // Someone else paid after all: Ben owes them now.
    await change(dinner, { paidBy: Cleo, among: [Ben], cents: 1000 });
    expect(await cents()).toEqual([0, 0]);
    expect((await group.state()).payments.map((p) => p.amount_cents).toSorted()).toEqual([300, 700]);
  });

  test("to money back, or by the version before, does the same", async () => {
    const { group, Anna, Ben, owedByBen, change, parts } = await flat();
    const [dinner, taxi] = [await owedByBen(1000), await owedByBen(1000, "Taxi")];
    const id = await group.addPayment(Ben, Anna, 2000, { [dinner]: 1000, [taxi]: 1000 });
    await change(dinner, { kind: "income", paidBy: Anna, among: [Ben] });
    expect(await parts()).toEqual({ [id]: { [taxi]: 1000 } });
    await rest("POST", "rpc/save_expense", {
      p_group_id: group.id,
      p_id: taxi,
      p_kind: "expense",
      p_description: "Taxi",
      p_amount_cents: 1000,
      p_payers: [{ member_id: Anna, paid_cents: 1000 }],
      p_category: "food",
      p_split_type: "exact",
      p_expense_date: "2026-01-01",
      p_notes: null,
      p_splits: [
        { member_id: Anna, share_cents: 750 },
        { member_id: Ben, share_cents: 250 },
      ],
      p_activity_kind: "expense_updated",
      p_activity_message: "Updated",
      p_actor_name: "Anna",
      p_activity_amount_cents: 1000,
      p_bill: null,
    });
    expect(await parts()).toEqual({ [id]: { [taxi]: 250 } });
  });
});

describe("deleting and restoring", () => {
  test("an expense: payments for it count as normal ones until it's back", async () => {
    const { anna, group, Anna, Ben, owedByBen, remove, restore, parts } = await flat();
    const [dinner, taxi] = [await owedByBen(1000), await owedByBen(500, "Taxi")];
    const id = await group.addPayment(Ben, Anna, 1500, { [dinner]: 1000, [taxi]: 500 });
    const before = await groupRows(group.id);
    await remove(`/expenses/${dinner}`);
    const { payments } = await group.state();
    expect(payments).toMatchObject([{ parts: [{ expense_id: taxi, amount_cents: 500 }], deleted_parts: [{ description: "Dinner", amount_cents: 1000 }] }]);
    // From a form that was opened before.
    const old = await anna.send("PATCH", group.path(`/payments/${id}`), payment(Ben, Anna, 1500, { [dinner]: 1000 }));
    expect([old.status, old.data.code]).toEqual([409, "parts_changed"]);
    await restore();
    expect(await parts()).toEqual({ [id]: { [dinner]: 1000, [taxi]: 500 } });
    expect({ ...(await groupRows(group.id)), activity: null }).toEqual({ ...before, activity: null });
  });

  test("an expense, after its payment was used for something else: it only gets back what's left", async () => {
    const { anna, group, Anna, Ben, owedByBen, remove, restore, parts, said } = await flat();
    const [dinner, taxi] = [await owedByBen(1000), await owedByBen(700, "Taxi")];
    const id = await group.addPayment(Ben, Anna, 1000, { [dinner]: 1000 });
    await remove(`/expenses/${dinner}`);
    await anna.must("PATCH", group.path(`/payments/${id}`), payment(Ben, Anna, 1000, { [taxi]: 700 }));
    expect((await group.state()).payments[0].deleted_parts).toEqual([{ description: "Dinner", amount_cents: 1000 }]);
    await restore();
    await expectRight(group);
    expect(await parts()).toEqual({ [id]: { [dinner]: 300, [taxi]: 700 } });
    expect(await said(1)).toEqual(["The payment Ben → Anna of 10.00 USD now covers 3.00 USD of “Dinner”, not 10.00 USD"]);
  });

  test("a payment: what it was for is open again, and when it's back it only covers what still is", async () => {
    const { group, Anna, Ben, owedByBen, remove, restore, parts, said } = await flat();
    const [dinner, taxi] = [await owedByBen(1000), await owedByBen(500, "Taxi")];
    const id = await group.addPayment(Ben, Anna, 1500, { [dinner]: 1000, [taxi]: 500 });
    await remove(`/payments/${id}`);
    await restore();
    expect(await parts()).toEqual({ [id]: { [dinner]: 1000, [taxi]: 500 } });
    await remove(`/payments/${id}`);
    const other = await group.addPayment(Ben, Anna, 800, { [dinner]: 800 });
    await restore();
    await expectRight(group);
    expect(await parts()).toEqual({ [other]: { [dinner]: 800 }, [id]: { [dinner]: 200, [taxi]: 500 } });
    expect(await said(2)).toEqual(["The payment Ben → Anna of 15.00 USD now covers 2.00 USD of “Dinner”, not 10.00 USD", "Restored payment: Ben → Anna $15.00"]);
  });

  test("a payment and its expense, in any order", async () => {
    const { anna, group, Anna, Ben, owedByBen, remove, parts } = await flat();
    const [dinner, taxi] = [await owedByBen(1000), await owedByBen(1000, "Taxi")];
    const id = await group.addPayment(Ben, Anna, 1000, { [dinner]: 1000 });
    await remove(`/expenses/${dinner}`);
    await anna.must("PATCH", group.path(`/payments/${id}`), payment(Ben, Anna, 1000, { [taxi]: 1000 }));
    await remove(`/payments/${id}`);
    const entries = (await group.state()).activity.filter((a) => a.can_restore);
    // The expense first. The payment then has two parts that together are more than it is.
    for (const e of entries.toReversed()) await anna.must("POST", group.path(`/activity/${e.id}/restore`));
    await expectRight(group);
    const total = Object.values((await parts())[id]).reduce((a, b) => a + b, 0);
    expect(total).toBe(1000);
  });
});

test("whoever is on a payment for an expense can be archived, and what it's for stays", async () => {
  const { anna, group, Anna, Ben, owedByBen, parts } = await flat();
  const dinner = await owedByBen(1000);
  const id = await group.addPayment(Ben, Anna, 1000, { [dinner]: 1000 });
  expect((await anna.send("DELETE", group.path(`/members/${Ben}`))).status).toBe(409);
  await anna.must("PATCH", group.path(`/members/${Ben}`), { archived: true });
  expect(await parts()).toEqual({ [id]: { [dinner]: 1000 } });
});

test("the export says what a payment was for", async () => {
  const { anna, group, Anna, Ben, owedByBen } = await flat();
  const [dinner, taxi] = [await owedByBen(1000), await owedByBen(500, "Taxi")];
  await group.addPayment(Ben, Anna, 1200, { [dinner]: 1000, [taxi]: 200 });
  const [heading, , , row] = (await anna.send("GET", group.path("/export"))).text.replace(/^\uFEFF/, "").split("\r\n");
  expect(heading).toBe("Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna,Ben,Cleo,Notes");
  expect(row).toBe("2026-06-02,Payment,For Dinner 10.00 + Taxi 2.00,,USD,12.00,Ben,Anna,,,,");
});

describe("at the same time", () => {
  test("two payments can't both be for the same money", async () => {
    const { anna, group, Anna, Ben, owedByBen } = await flat();
    for (let round = 0; round < 5; round++) {
      const dinner = await owedByBen(1000);
      const replies = await Promise.all(Array.from({ length: 6 }, () => anna.send("POST", group.path("/payments"), payment(Ben, Anna, 400, { [dinner]: 400 }))));
      expect(replies.map((r) => r.status).toSorted()).toEqual([200, 200, 409, 409, 409, 409]);
      expect(replies.find((r) => r.status === 409)!.data.code).toBe("parts_changed");
    }
    // Nothing is left of the ones that were refused.
    expect((await group.state()).payments).toHaveLength(10);
    await expectRight(group);
  });

  test("a payment waits for a change of its expense, and the other way round", async () => {
    const { anna, group, Anna, Ben, owedByBen, parts } = await flat();
    const dinner = await owedByBen(1000);
    const pay = () => anna.send("POST", group.path("/payments"), payment(Ben, Anna, 1000, { [dinner]: 1000 }));
    const smaller = [{ member_id: Anna, paid_cents: 600 }];
    const save = (tx: typeof sql) =>
      tx`select save_expense(${group.id}, ${dinner}, 'expense', 'Dinner', 600, ${JSON.stringify(smaller)}::text::jsonb, 'food', 'exact', '2026-01-01', null,
           ${JSON.stringify([{ member_id: Ben, share_cents: 600 }])}::text::jsonb)`;
    const paying = await sql.begin(async (tx) => {
      await save(tx);
      const reply = pay();
      await untilWaitingFor(tx);
      return { reply };
    });
    expect((await paying.reply).status).toBe(409);

    // Deleting it: the same.
    const late = await sql.begin(async (tx) => {
      await tx`select set_deleted(${group.id}, ${dinner}, null, true, 'x', 'x')`;
      const reply = anna.send("POST", group.path("/payments"), payment(Ben, Anna, 600, { [dinner]: 600 }));
      await untilWaitingFor(tx);
      return { reply };
    });
    expect((await late.reply).status).toBe(409);

    const taxi = await owedByBen(1000, "Taxi");
    const part = JSON.stringify([{ expense_id: taxi, amount_cents: 1000 }]);
    const { reply, id } = await sql.begin(async (tx) => {
      const [{ id }] = await tx`select save_payment(${group.id}, null, ${Ben}, ${Anna}, 1000, '2026-01-01', null, ${part}::text::jsonb, 'x', 'x') as id`;
      const reply = { done: anna.send("PUT", group.path(`/expenses/${taxi}`), expense({ paidBy: Anna, among: [Ben], cents: 250, description: "Taxi" })) };
      await untilWaitingFor(tx);
      return { reply, id };
    });
    expect((await reply.done).status).toBe(200);
    expect(await parts()).toEqual({ [id]: { [taxi]: 250 } });
  });

  test("restoring a payment waits for another one that takes its place", async () => {
    const { anna, group, Anna, Ben, owedByBen, remove, parts } = await flat();
    const dinner = await owedByBen(1000);
    const id = await group.addPayment(Ben, Anna, 1000, { [dinner]: 1000 });
    await remove(`/payments/${id}`);
    const entry = (await group.state()).activity.find((a) => a.can_restore)!;
    const part = JSON.stringify([{ expense_id: dinner, amount_cents: 600 }]);
    const { reply, other } = await sql.begin(async (tx) => {
      const [{ id: other }] = await tx`select save_payment(${group.id}, null, ${Ben}, ${Anna}, 600, '2026-01-01', null, ${part}::text::jsonb, 'x', 'x') as id`;
      const reply = { done: anna.send("POST", group.path(`/activity/${entry.id}/restore`)) };
      await untilWaitingFor(tx);
      return { reply, other };
    });
    expect((await reply.done).data).toEqual({ restored: true });
    expect(await parts()).toEqual({ [id]: { [dinner]: 400 }, [other]: { [dinner]: 600 } });
  });

  test("everything that touches expenses, payments and people goes through without a deadlock, and stays right", async () => {
    const { anna, group, Anna, Ben, Cleo, owedByBen } = await flat();
    const expenses = await Promise.all(Array.from({ length: 5 }, (_, i) => owedByBen(1000, `Expense ${i}`)));
    const payments = await Promise.all(Array.from({ length: 5 }, () => group.addPayment(Ben, Anna, 2000)));
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const some = () => Object.fromEntries(expenses.filter(() => next(2)).map((id) => [id, 100 + next(300)]));
    const restoreOne = async () => {
      const entry = (await group.state()).activity.filter((a) => a.can_restore)[0];
      return entry && anna.send("POST", group.path(`/activity/${entry.id}/restore`));
    };
    const actions: (() => Promise<{ status: number; text: string } | undefined>)[] = [
      () => anna.send("PATCH", group.path(`/payments/${payments[next(5)]}`), payment(Ben, Anna, 2000 - next(1500), some())),
      () => anna.send("PATCH", group.path(`/payments/${payments[next(5)]}`), payment(Ben, Anna, 2000, some())),
      () => anna.send("POST", group.path("/payments"), payment(Ben, Anna, 2000, some())),
      () => anna.send("PATCH", group.path(`/payments/${payments[next(5)]}`), payment(next(4) ? Ben : Cleo, Anna, 300 + next(1700))),
      () =>
        anna.send("PUT", group.path(`/expenses/${expenses[next(5)]}`), expense({ paidBy: next(5) ? Anna : { [Anna]: 300, [Cleo]: 700 }, among: next(2) ? [Ben] : [Ben, Cleo] })),
      () => anna.send("DELETE", group.path(`/expenses/${expenses[next(5)]}`)),
      () => anna.send("DELETE", group.path(`/payments/${payments[next(5)]}`)),
      restoreOne,
      restoreOne,
      // Goes through all expenses in it, in any order.
      async () => {
        const { data } = await anna.send("POST", group.path("/categories"), { label: `Category ${next(1e9)}` });
        await sql`update expenses set category = ${data.id} where id = ${expenses[next(5)]} and group_id = ${group.id}`;
        return anna.send("DELETE", group.path(`/categories/${data.id}`));
      },
      async () => {
        const { data } = await anna.send("POST", group.path("/members"), { name: `Person ${next(1e9)}` });
        return anna.send("DELETE", group.path(`/members/${data.id}`));
      },
    ];
    const seen = new Set<number>();
    for (let round = 0; round < 12; round++) {
      const replies = await Promise.all(Array.from({ length: 14 }, () => actions[next(actions.length)]()));
      for (const r of replies) {
        if (!r) continue;
        seen.add(r.status);
        expect([200, 404, 409], r.text).toContain(r.status);
      }
      await expectRight(group);
    }
    expect(seen).toContain(200);
    expect((await sql`select count(*)::int as n from payment_parts where group_id = ${group.id}`)[0].n).toBeGreaterThan(0);
  });

  test("a payment for several expenses and removing their category can't wait for each other for good", async () => {
    const { anna, group, Anna, Ben, owedByBen } = await flat();
    const ids = [await owedByBen(1000), await owedByBen(1000), await owedByBen(1000)].toSorted();
    // As remove_category goes through them, which can be in this order.
    const { reply } = await sql.begin(async (tx) => {
      await tx`select 1 from categories where group_id = ${group.id} and id = 'food' for update`;
      await tx`update expenses set category = 'general' where id = ${ids[2]}`;
      const reply = anna.send("POST", group.path("/payments"), payment(Ben, Anna, 3000, Object.fromEntries(ids.map((id) => [id, 1000]))));
      await untilWaitingFor(tx);
      // Fails right away if the payment has it already.
      await tx`select 1 from expenses where id = ${ids[0]} for update nowait`;
      await tx`update expenses set category = 'general' where id = ${ids[0]}`;
      return { reply };
    });
    expect((await reply).status).toBe(200);
  });
});
