import { describe, expect, test } from "bun:test";
import type { Activity, DeletedItems, GroupSummary } from "../../src/lib/types";
import { groupRows, sql, untilWaitingFor } from "../support/database";
import { expense, type Group, newGroup, newUser, payment } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  /** The entry about the last thing that was deleted. */
  const deletion = async () => (await group.state()).activity.find((a) => /^(expense|payment)_deleted$/.test(a.kind))!;
  const restore = (id: number | string) => anna.send("POST", group.path(`/activity/${id}/restore`));
  const remove = (path: string) => anna.must("DELETE", group.path(path));
  const net = async () => ((await anna.must("GET", "/api/groups")).groups as GroupSummary[])[0].net_cents;
  return { anna, group, p: group.people, deletion, restore, remove, net };
}

/** Everything stored except the activity log, which is allowed to grow. */
const ledger = async (group: Group) => ({ ...(await groupRows(group.id)), activity: null });

describe("what's deleted counts nowhere", () => {
  test("not in the group, the export, or a balance", async () => {
    const { anna, group, p, remove, net } = await flat();
    const kept = await group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 700, description: "Kept" });
    const before = await group.state();
    const ids = [
      await group.addExpense({ paidBy: { [p.Anna]: 900, [p.Ben]: 100 }, among: [p.Cleo], description: "Gone" }),
      await group.addExpense({ kind: "income", paidBy: p.Ben, among: [p.Anna], description: "Gone too" }),
    ];
    const paid = [await group.addPayment(p.Anna, p.Ben, 50), await group.addPayment(p.Cleo, p.Anna, 30)];
    expect(await net()).toBe(700 + 900 + 1000 + 50 - 30);
    for (const id of ids) await remove(`/expenses/${id}`);
    expect(await net()).toBe(700 + 50 - 30);
    for (const id of paid) await remove(`/payments/${id}`);
    expect(await net()).toBe(700);

    const { expenses, payments } = await group.state();
    expect(expenses).toEqual(before.expenses);
    expect(expenses.map((e) => e.id)).toEqual([kept]);
    expect(payments).toEqual([]);
    const rows = (await anna.send("GET", group.path("/export"))).text.trimEnd().split("\r\n");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain("Kept");
  });

  test("it can't be edited or deleted again", async () => {
    const { anna, group, p, remove } = await flat();
    const e = `/expenses/${await group.addExpense({ paidBy: p.Anna, among: [p.Ben] })}`;
    const m = `/payments/${await group.addPayment(p.Ben, p.Anna, 100)}`;
    await remove(e);
    await remove(m);
    const before = await groupRows(group.id);
    for (const [method, path, body] of [
      ["PUT", e, expense({ paidBy: p.Ben, among: [p.Anna] })],
      ["DELETE", e],
      ["PATCH", m, payment(p.Anna, p.Cleo)],
      ["DELETE", m],
    ] as const) {
      expect((await anna.send(method, group.path(path), body)).status, `${method} ${path}`).toBe(404);
    }
    expect(await groupRows(group.id)).toEqual(before);
  });

  test("it doesn't keep someone from being archived, or count in a category that's removed", async () => {
    const { anna, group, p, remove } = await flat();
    const [one, two] = [await group.addExpense({ paidBy: p.Anna, among: [p.Ben] }), await group.addExpense({ paidBy: p.Anna, among: [p.Anna] })];
    const archive = () => anna.send("PATCH", group.path(`/members/${p.Ben}`), { archived: true });
    expect((await archive()).status).toBe(409);
    await remove(`/expenses/${one}`);
    expect((await archive()).status).toBe(200);
    expect(await anna.must("DELETE", group.path("/categories/food"))).toEqual({ moved: 1 });
    expect((await group.state()).activity[0].message).toBe("Removed the category “Food & drink” and moved 1 expense to “General”");
    expect((await group.state()).expenses.map((e) => e.id)).toEqual([two]);
  });

  test("but whoever is on it can't be deleted, only archived", async () => {
    const { anna, group, p, remove } = await flat();
    await anna.must("POST", group.path("/members"), { name: "Dan" });
    const Dan = (await group.state()).members.find((m) => m.name === "Dan")!.id;
    expect((await group.state()).with_history).toEqual([]);
    await remove(`/expenses/${await group.addExpense({ paidBy: { [p.Anna]: 500, [p.Ben]: 500 }, among: [p.Anna] })}`);
    await remove(`/expenses/${await group.addExpense({ paidBy: p.Anna, among: [Dan] })}`);
    await remove(`/payments/${await group.addPayment(p.Cleo, p.Anna, 100)}`);
    expect((await group.state()).with_history.toSorted()).toEqual([p.Anna, p.Ben, p.Cleo, Dan].toSorted());
    for (const id of [p.Ben, p.Cleo, Dan]) {
      expect((await anna.send("DELETE", group.path(`/members/${id}`))).status).toBe(409);
      expect((await anna.send("PATCH", group.path(`/members/${id}`), { archived: true })).status).toBe(200);
    }
  });
});

describe("restoring", () => {
  test("brings back exactly what was there, and logs it", async () => {
    const { group, p, deletion, restore, remove, net } = await flat();
    const e = await group.addExpense({ kind: "income", paidBy: { [p.Anna]: 600, [p.Ben]: 400 }, among: { [p.Ben]: 33.333, [p.Cleo]: 66.667 }, split: "percent" });
    const m = await group.addPayment(p.Ben, p.Anna, 1234);
    const [before, state, balance] = [await ledger(group), await group.state(), await net()];
    for (const [path, kind, what] of [
      [`/expenses/${e}`, "expense", "money back “Dinner” — $10.00"],
      [`/payments/${m}`, "payment", "payment: Ben → Anna $12.34"],
    ]) {
      await remove(path);
      const entry = await deletion();
      expect(entry).toMatchObject({ kind: `${kind}_deleted`, message: `Deleted ${what}`, can_restore: true });
      expect(await ledger(group)).not.toEqual(before);
      expect((await restore(entry.id)).data).toEqual({ restored: true });
      expect(await ledger(group)).toEqual(before);
      const { activity } = await group.state();
      expect(activity[0]).toMatchObject({ kind: `${kind}_restored`, message: `Restored ${what}`, actor_name: "Anna", can_restore: false });
      expect(activity.some((a) => a.can_restore)).toBe(false);
    }
    const after = await group.state();
    expect([after.expenses, after.payments]).toEqual([state.expenses, state.payments]);
    expect(await net()).toBe(balance);
    // And again, from the start.
    await remove(`/expenses/${e}`);
    expect((await restore((await deletion()).id)).data).toEqual({ restored: true });
    expect(await ledger(group)).toEqual(before);
  });

  test("twice does nothing more", async () => {
    const { group, p, deletion, restore, remove } = await flat();
    await remove(`/expenses/${await group.addExpense({ paidBy: p.Anna, among: [p.Ben] })}`);
    const { id } = await deletion();
    await restore(id);
    const before = await groupRows(group.id);
    const again = await restore(id);
    expect([again.status, again.data]).toEqual([200, { restored: false }]);
    expect(await groupRows(group.id)).toEqual(before);
  });

  test("only the newest deletion of something can be undone", async () => {
    const { anna, group, p, restore, remove } = await flat();
    for (const [path, method, edited, what] of [
      [`/expenses/${await group.addExpense({ paidBy: p.Anna, among: [p.Ben] })}`, "PUT", expense({ paidBy: p.Ben, among: [p.Anna], cents: 5 }), "“Dinner” — $0.05"],
      [`/payments/${await group.addPayment(p.Ben, p.Anna, 100)}`, "PATCH", payment(p.Anna, p.Cleo, 5), "payment: Anna → Cleo $0.05"],
    ] as const) {
      const offers = async () => (await group.state()).activity.filter((a) => a.can_restore);
      await remove(path);
      const [old] = await offers();
      expect((await restore(old.id)).data).toEqual({ restored: true });
      await anna.must(method, group.path(path), edited);
      await remove(path);
      const offered = await offers();
      expect(offered.map((a) => a.message)).toEqual([`Deleted ${what}`]);

      const before = await groupRows(group.id);
      const reply = await restore(old.id);
      expect([reply.status, reply.data.error]).toEqual([409, "This was restored and deleted again since then. Use the newest entry about it to restore it."]);
      expect(await groupRows(group.id)).toEqual(before);
      // The database refuses it too, in case it's deleted again just after the server looked.
      const [{ done }] = await sql`
        select set_deleted(${group.id}, expense_id, payment_id, false, 'x', 'x', '{}', created_at) as done from activity where id = ${old.id}`;
      expect(done).toBe(false);
      expect(await groupRows(group.id)).toEqual(before);

      expect((await restore(offered[0].id)).data).toEqual({ restored: true });
      for (const id of [offered[0].id, old.id]) expect((await restore(id)).data).toEqual({ restored: false });
    }
  });

  test("something deleted longer ago than the entries that are loaded isn't offered through an older one", async () => {
    const { group, p, deletion, restore, remove } = await flat();
    const path = `/expenses/${await group.addExpense({ paidBy: p.Anna, among: [p.Ben] })}`;
    await remove(path);
    const old = await deletion();
    await restore(old.id);
    await remove(path);
    // As if the newer deletion were out of sight, and the older one weren't.
    await sql`update activity set created_at = created_at - interval '1 year' where group_id = ${group.id} and id > ${old.id}`;
    await sql`insert into activity (group_id, kind, message) select ${group.id}, 'member_updated', 'Filler' from generate_series(1, 195)`;
    const { activity } = await group.state();
    expect(activity).toHaveLength(200);
    expect(activity.find((a) => a.id === old.id)).toMatchObject({ can_restore: false });
  });

  test.each(["expense", "payment"])("the same %s by two people at once is logged once", async (kind) => {
    const { group, p, deletion, restore, remove } = await flat();
    const [e, m] = kind === "expense" ? [await group.addExpense({ paidBy: p.Anna, among: [p.Ben] }), null] : [null, await group.addPayment(p.Ben, p.Anna, 100)];
    await remove(e ? `/expenses/${e}` : `/payments/${m}`);
    const { id } = await deletion();
    const second = await sql.begin(async (tx) => {
      await tx`select set_deleted(${group.id}, ${e}, ${m}, false, 'Ben', 'Restored it')`;
      const reply = restore(id);
      await untilWaitingFor(tx);
      return { reply };
    });
    expect((await second.reply).data).toEqual({ restored: false });
    const { activity, expenses, payments } = await group.state();
    expect(activity.filter((a) => a.kind.endsWith("_restored")).map((a) => a.actor_name)).toEqual(["Ben"]);
    expect(expenses.length + payments.length).toBe(1);
  });

  test("an expense whose category was removed since goes to General", async () => {
    const { anna, group, p, deletion, restore, remove } = await flat();
    await remove(`/expenses/${await group.addExpense({ paidBy: p.Anna, among: [p.Ben] })}`);
    expect(await anna.must("DELETE", group.path("/categories/food"))).toEqual({ moved: 0 });
    await restore((await deletion()).id);
    expect((await group.state()).expenses.map((e) => e.category)).toEqual(["general"]);
  });

  test("something of a person archived since leaves them archived, with a balance", async () => {
    const { anna, group, p, deletion, restore, remove, net } = await flat();
    await remove(`/expenses/${await group.addExpense({ paidBy: p.Anna, among: [p.Ben] })}`);
    await anna.must("PATCH", group.path(`/members/${p.Ben}`), { archived: true });
    expect((await restore((await deletion()).id)).data).toEqual({ restored: true });
    expect((await group.state()).members.find((m) => m.id === p.Ben)!.archived).toBe(true);
    expect(await net()).toBe(1000);
  });

  test("isn't offered for deletions from before it was possible, nor for other entries", async () => {
    const { group, p, restore } = await flat();
    await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
    const [old] = await sql`insert into activity (group_id, kind, message) values (${group.id}, 'expense_deleted', 'Deleted “Old”') returning id`;
    const { activity } = await group.state();
    expect(activity.map((a) => a.can_restore)).not.toContain(true);
    const before = await groupRows(group.id);
    expect((await restore(old.id)).status).toBe(409);
    for (const id of [activity.find((a) => a.kind === "expense_added")!.id, "0", "-1", "nope", "1e3", "9".repeat(30), "%00"]) {
      expect((await restore(id)).status, String(id)).toBe(404);
    }
    expect(await groupRows(group.id)).toEqual(before);
  });
});

describe("the list of what's deleted", () => {
  async function listed(group: Group, client: Awaited<ReturnType<typeof newUser>>) {
    const pages: Activity[][] = [];
    for (let next: number | null = 0; next !== null; ) {
      const page: DeletedItems = await client.must("GET", group.path(next ? `/deleted?before=${next}` : "/deleted"));
      pages.push(page.items);
      next = page.next;
    }
    return pages;
  }

  test("has each thing once, with its latest deletion, until it's restored", async () => {
    const { anna, group, p, deletion, restore, remove } = await flat();
    expect(await listed(group, anna)).toEqual([[]]);
    const e = `/expenses/${await group.addExpense({ paidBy: p.Anna, among: [p.Ben] })}`;
    await remove(e);
    await restore((await deletion()).id);
    expect(await listed(group, anna)).toEqual([[]]);
    await remove(e);
    await remove(`/payments/${await group.addPayment(p.Ben, p.Anna, 100)}`);
    // The same entries as in the log.
    const offered = (await group.state()).activity.filter((a) => a.can_restore);
    expect(offered.map((a) => a.kind)).toEqual(["payment_deleted", "expense_deleted"]);
    expect(await listed(group, anna)).toEqual([offered]);
    for (const { id } of offered) await restore(id);
    expect(await listed(group, anna)).toEqual([[]]);
    for (const before of ["", "x", "-1", "1.5", "9".repeat(30)]) expect((await anna.send("GET", group.path(`/deleted?before=${before}`))).status, before).toBe(400);
  });

  test("goes back to the very first of 1,205, long after they left the log", async () => {
    const { anna, group, p, restore } = await flat();
    await sql.begin(async (tx) => {
      // Two at a time were deleted together, so times alone couldn't tell where a page ends.
      await tx`
        with gone as (
          insert into payments (group_id, from_member, to_member, amount_cents, payment_date, deleted_at)
          select ${group.id}, ${p.Ben}, ${p.Anna}, n, '2024-01-01', timestamptz '2024-01-01' + n / 2 * interval '1 minute' from generate_series(1, 1205) n returning *)
        insert into activity (group_id, kind, message, payment_id, amount_cents, created_at)
        select group_id, 'payment_deleted', 'Deleted ' || amount_cents, id, amount_cents, deleted_at from gone order by amount_cents`;
      await tx`insert into activity (group_id, kind, message) select ${group.id}, 'member_updated', 'Filler' from generate_series(1, 200)`;
    });
    expect((await group.state()).activity.some((a) => a.can_restore)).toBe(false);
    const pages = await listed(group, anna);
    expect(pages.map((page) => page.length)).toEqual([...Array(12).fill(100), 5]);
    const all = pages.flat();
    expect(all.map((a) => a.amount_cents)).toEqual(Array.from({ length: 1205 }, (_, i) => 1205 - i));
    expect((await restore(all.at(-1)!.id)).data).toEqual({ restored: true });
    expect((await group.state()).payments.map((m) => m.amount_cents)).toEqual([1]);
    expect((await listed(group, anna)).flat()).toEqual(all.slice(0, -1));
  });
});

describe("while someone else is just deleting it", () => {
  test("an edit is a 404 and changes nothing, and so is deleting it too", async () => {
    const { anna, group, p } = await flat();
    const e = await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
    const m = await group.addPayment(p.Ben, p.Anna, 100);
    for (const [ids, method, path, body] of [
      [[e, null], "PUT", `/expenses/${e}`, expense({ paidBy: p.Ben, among: [p.Cleo], cents: 5 })],
      [[e, null], "DELETE", `/expenses/${e}`, undefined],
      [[null, m], "PATCH", `/payments/${m}`, payment(p.Anna, p.Cleo, 5)],
      [[null, m], "DELETE", `/payments/${m}`, undefined],
    ] as const) {
      const late = await sql.begin(async (tx) => {
        await tx`select set_deleted(${group.id}, ${ids[0]}, ${ids[1]}, true, 'Ben', 'Deleted it')`;
        const reply = anna.send(method, group.path(path), body);
        await untilWaitingFor(tx);
        return { reply };
      });
      expect((await late.reply).status, `${method} ${path}`).toBe(404);
      const { activity } = await group.state();
      expect(activity[0]).toMatchObject({ message: "Deleted it", actor_name: "Ben" });
      await anna.must("POST", group.path(`/activity/${activity[0].id}/restore`));
    }
    const { expenses, payments } = await group.state();
    expect(expenses).toMatchObject([{ amount_cents: 1000, payers: [{ member_id: p.Anna }] }]);
    expect(payments).toMatchObject([{ from_member: p.Ben, amount_cents: 100 }]);
  });

  test.each(["expense", "payment"])("deleting and restoring something that's just being edited (%s) logs what it is by then", async (kind) => {
    const { group, p, deletion, restore, remove } = await flat();
    const id = kind === "expense" ? await group.addExpense({ paidBy: p.Anna, among: [p.Ben] }) : await group.addPayment(p.Ben, p.Anna, 100);
    /** Do something while a change of the amount is about to land. */
    const during = async (cents: number, action: () => Promise<unknown>) => {
      const { done } = await sql.begin(async (tx) => {
        await tx`update ${tx(`${kind}s`)} set amount_cents = ${cents} where id = ${id}`;
        const done = action();
        await untilWaitingFor(tx);
        return { done };
      });
      await done;
      return (await group.state()).activity[0];
    };
    expect(await during(200, () => remove(`/${kind}s/${id}`))).toMatchObject({ kind: `${kind}_deleted`, message: expect.stringContaining("$2.00"), amount_cents: 200 });
    const entry = await deletion();
    expect(await during(300, () => restore(entry.id))).toMatchObject({ kind: `${kind}_restored`, message: expect.stringContaining("$3.00"), amount_cents: 300 });
  });
});
