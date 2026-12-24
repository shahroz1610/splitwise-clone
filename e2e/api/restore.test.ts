import { describe, expect, test } from "bun:test";
import type { GroupSummary } from "../../src/lib/types";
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
});
