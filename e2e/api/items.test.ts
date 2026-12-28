import { describe, expect, test } from "bun:test";
import type { Bill, SavedBill } from "../../src/lib/types";
import { groupRows, sql, untilWaitingFor } from "../support/database";
import { expense, itemized, NO_SUCH_ID, newGroup, newUser, schedule } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  const { Anna, Ben, Cleo } = group.people;
  const read = (id: string): Promise<SavedBill> => anna.must("GET", group.path(`/expenses/${id}/bill`));
  const shares = async (id: string) => Object.fromEntries((await group.state()).expenses.find((e) => e.id === id)!.splits.map((s) => [s.member_id, s.share_cents]));
  /** Pasta for Anna, pizza for Ben, and wine that Anna and Cleo share. */
  const dinner = () =>
    itemized({
      paidBy: Anna,
      items: [
        ["Pasta", 1200, [Anna]],
        ["Pizza", 1050, [Ben]],
        ["Wine", 1801, [Cleo, Anna]],
      ],
      tax: 333,
      tip: 500,
      discount: 250,
    });
  return { anna, group, Anna, Ben, Cleo, read, shares, dinner };
}

const total = (shares: Record<string, number>) => Object.values(shares).reduce((a, b) => a + b, 0);

describe("an expense that's split by item", () => {
  test("is saved with its items, and shares worked out from them", async () => {
    const { anna, group, Anna, Ben, Cleo, read, shares, dinner } = await flat();
    // Whatever else is sent, the shares come from the items.
    const { id } = await anna.must("POST", group.path("/expenses"), { ...dinner(), entries: [{ member_id: Ben, value: 100 }], shares: [{ member_id: Ben, share_cents: 4634 }] });
    // 46.34 for 40.51 worth of items: 12.00 + 9.005 of it for Anna, 10.50 for Ben, 9.005 for Cleo.
    expect(await shares(id)).toEqual({ [Anna]: 2403, [Ben]: 1201, [Cleo]: 1030 });
    const saved = (await group.state()).expenses[0];
    expect(saved).toMatchObject({ amount_cents: 4634, split_type: "itemized", payers: [{ member_id: Anna, paid_cents: 4634 }] });
    expect(await read(id)).toEqual({
      updated_at: saved.updated_at,
      tax_cents: 333,
      tip_cents: 500,
      discount_cents: 250,
      items: [
        { id: expect.any(String), name: "Pasta", amount_cents: 1200, member_ids: [Anna] },
        { id: expect.any(String), name: "Pizza", amount_cents: 1050, member_ids: [Ben] },
        { id: expect.any(String), name: "Wine", amount_cents: 1801, member_ids: [Anna, Cleo].sort() },
      ],
    });
  });

  test("counts like any other in balances, the group list and the export", async () => {
    const { anna, group, Ben, dinner } = await flat();
    await anna.must("POST", group.path("/expenses"), dinner());
    expect((await anna.must("GET", "/api/groups")).groups[0].net_cents).toBe(4634 - 2403);
    expect((await anna.send("GET", group.path("/export"))).text).toContain("2026-06-01,Expense,Dinner,Food & drink,USD,46.34,Anna,,24.03,12.01,10.30,");
    await group.addPayment(Ben, group.people.Anna, 1201);
    expect((await anna.send("PATCH", group.path(`/members/${Ben}`), { archived: true })).status).toBe(200);
  });

  test("can be changed: items that stay keep their ids, whatever their order", async () => {
    const { anna, group, Anna, Ben, Cleo, read, shares, dinner } = await flat();
    const { id } = await anna.must("POST", group.path("/expenses"), dinner());
    const [pasta, pizza, wine] = (await read(id)).items;
    const body = dinner();
    const bill: Bill = {
      items: [{ ...wine, member_ids: [Ben] }, { id: null, name: " Water ", amount_cents: 300, member_ids: [Anna, Ben, Cleo] }, pasta],
      tax_cents: 0,
      tip_cents: 0,
      discount_cents: 1,
    };
    await anna.must("PUT", group.path(`/expenses/${id}`), { ...body, amount_cents: 3300, payers: [{ member_id: Ben, paid_cents: 3300 }], bill });
    const { items, discount_cents } = await read(id);
    expect(items).toEqual([{ ...wine, member_ids: [Ben] }, { id: expect.any(String), name: "Water", amount_cents: 300, member_ids: [Anna, Ben, Cleo].sort() }, pasta]);
    expect(discount_cents).toBe(1);
    expect([pasta.id, pizza.id, wine.id]).not.toContain(items[1].id);
    expect(total(await shares(id))).toBe(3300);
    expect((await group.state()).activity[0].message).toBe("Updated “Dinner” — $33.00 paid by Ben");
  });

  test("loses its items when it's split another way, and gets new ones when it's split by item again", async () => {
    const { anna, group, Anna, Ben, read, shares, dinner } = await flat();
    const { id } = await anna.must("POST", group.path("/expenses"), dinner());
    // Items that come along with another split don't count.
    await anna.must("PUT", group.path(`/expenses/${id}`), { ...expense({ paidBy: Anna, among: [Anna, Ben], cents: 1000 }), bill: dinner().bill });
    expect(await shares(id)).toEqual({ [Anna]: 500, [Ben]: 500 });
    expect(await read(id)).toMatchObject({ items: [], tax_cents: 0, tip_cents: 0, discount_cents: 0 });
    expect(await groupRows(group.id)).toMatchObject({ items: null, item_people: null });
    await anna.must("PUT", group.path(`/expenses/${id}`), dinner());
    expect((await read(id)).items).toHaveLength(3);
  });

  test("keeps them while it's deleted, and has them back when it's restored", async () => {
    const { anna, group, read, shares, dinner } = await flat();
    const { id } = await anna.must("POST", group.path("/expenses"), dinner());
    const before = [await read(id), await shares(id)];
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    expect((await anna.send("GET", group.path(`/expenses/${id}/bill`))).status).toBe(404);
    expect((await anna.send("PUT", group.path(`/expenses/${id}`), dinner())).status).toBe(404);
    await anna.must("POST", group.path(`/activity/${(await group.state()).activity[0].id}/restore`));
    expect([await read(id), await shares(id)]).toEqual(before);
  });

  test.each([NO_SUCH_ID, "zzz"])("the items of the missing expense %s are a 404", async (id) => {
    const { anna, group } = await flat();
    expect((await anna.send("GET", group.path(`/expenses/${id}/bill`))).status).toBe(404);
  });
});

test("what doesn't make sense is refused with a reason, and changes nothing", async () => {
  const { anna, group, Anna, Ben, dinner } = await flat();
  const { id } = await anna.must("POST", group.path("/expenses"), dinner());
  const good = itemized({ paidBy: Anna, items: [["Soup", 1000, [Anna, Ben]]] });
  const [soup] = good.bill.items;
  const withItem = (change: object) => ({ bill: { ...good.bill, items: [{ ...soup, ...change }] } });
  const paid = (cents: number) => ({ amount_cents: cents, payers: [{ member_id: Anna, paid_cents: cents }] });
  const wrong = "Item 1 (“Soup”): enter an amount greater than zero.";
  const before = await groupRows(group.id);
  for (const [change, reason] of [
    [{ bill: undefined }, "Add at least one item."],
    [{ bill: null }, "Add at least one item."],
    [{ bill: { ...good.bill, items: "Soup" } }, "Add at least one item."],
    [{ bill: { ...good.bill, items: [] } }, "Add at least one item."],
    [{ bill: { ...good.bill, items: [null] } }, "Item 1: say what it is."],
    [withItem({ name: "  " }), "Item 1: say what it is."],
    [withItem({ name: 5 }), "Item 1: say what it is."],
    [withItem({ name: "x".repeat(101) }), `Item 1 (“${"x".repeat(101)}”): the name is too long.`],
    [withItem({ amount_cents: 0 }), wrong],
    [withItem({ amount_cents: -1000 }), wrong],
    [withItem({ amount_cents: 999.5 }), wrong],
    [withItem({ amount_cents: "1000" }), wrong],
    [withItem({ amount_cents: null }), wrong],
    [withItem({ amount_cents: 1e13 + 1 }), "Item 1 (“Soup”): the amount is too large."],
    [withItem({ amount_cents: 2 ** 53 }), "Item 1 (“Soup”): the amount is too large."],
    [withItem({ member_ids: [] }), "Item 1 (“Soup”): choose who had it."],
    [withItem({ member_ids: Anna }), "Item 1 (“Soup”): choose who had it."],
    [withItem({ member_ids: [Anna, Anna] }), "Item 1 (“Soup”): someone is on it twice."],
    [withItem({ member_ids: [Anna, NO_SUCH_ID] }), "One of the selected people no longer exists."],
    [{ bill: { ...good.bill, items: Array.from({ length: 101 }, () => soup) } }, "An expense can have at most 100 items."],
    [{ bill: { ...good.bill, items: [soup, soup].map((i) => ({ ...i, id: NO_SUCH_ID })) } }, "An item appears twice."],
    [{ bill: { ...good.bill, tax_cents: -1 } }, "The tax can't be negative."],
    [{ bill: { ...good.bill, tip_cents: -1 } }, "The tip can't be negative."],
    [{ bill: { ...good.bill, discount_cents: -1 } }, "The discount can't be negative."],
    // Without a limit on each, these come to 10.00.
    [{ bill: { ...good.bill, tax_cents: 1e13 + 1, discount_cents: 1e13 + 1 } }, "The tax is too large."],
    [{ bill: { ...good.bill, tip_cents: 1e13 + 1, discount_cents: 1e13 + 1 } }, "The tip is too large."],
    [{ bill: { ...good.bill, tip_cents: 1e13, discount_cents: 1e13 + 1 } }, "The discount is too large."],
    [{ bill: { ...good.bill, tax_cents: "a bit" } }, "Enter a valid amount for the tax, or leave it empty."],
    [{ bill: { ...good.bill, discount_cents: 1000 } }, "The discount has to be less than everything else together."],
    [{ bill: { ...good.bill, tip_cents: 1 } }, "The items, tax, tip and discount come to 10.01, but the amount is 10.00."],
    [paid(999), "The items, tax, tip and discount come to 10.00, but the amount is 9.99."],
    [{ amount_cents: undefined }, "Amount must be greater than zero."],
    [{ kind: "income" }, "Money back can't be split by item."],
  ] as [object, string][]) {
    for (const [method, path] of [
      ["POST", "/expenses"],
      ["PUT", `/expenses/${id}`],
    ]) {
      const reply = await anna.send(method, group.path(path), { ...good, ...change });
      expect([reply.status, reply.data], `${method} ${JSON.stringify(change).slice(0, 200)}`).toEqual([400, { error: reason }]);
    }
  }
  expect(await groupRows(group.id)).toEqual(before);
});

test("not for what repeats, nor as the default split", async () => {
  const { anna, group, Anna, Ben } = await flat();
  const { expense_date, ...rest } = itemized({ paidBy: Anna, items: [["Soup", 1000, [Anna, Ben]]] });
  const id = await group.addSchedule({ paidBy: Anna, among: [Ben], date: "2030-01-01" });
  const before = await groupRows(group.id);
  const body = { ...schedule({ paidBy: Anna, among: [Ben], date: "2030-01-01" }), ...rest };
  for (const [method, path] of [
    ["POST", "/schedules"],
    ["PUT", `/schedules/${id}`],
  ]) {
    const reply = await anna.send(method, group.path(path), body);
    expect([reply.status, reply.data]).toEqual([400, { error: "An expense that repeats can't be split by item." }]);
  }
  expect((await anna.send("PATCH", group.path("/settings"), { default_split: { split_type: "itemized", entries: [{ member_id: Anna, value: 0 }] } })).status).toBe(400);
  expect(await groupRows(group.id)).toEqual(before);
});

describe("someone on an item", () => {
  test("can't be deleted, not even if their share is nothing or the expense is", async () => {
    const { anna, group, Anna, Ben } = await flat();
    const id = await group.addItemized({ paidBy: Anna, items: [["Sweet", 1, [Anna, Ben].sort()]] });
    const last = [Anna, Ben].sort()[1];
    expect((await group.state()).expenses[0].splits.find((s) => s.member_id === last)!.share_cents).toBe(0);
    const remove = () => anna.send("DELETE", group.path(`/members/${Ben}`));
    expect((await remove()).status).toBe(409);
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    expect((await remove()).status).toBe(409);
    expect((await group.state()).with_history.toSorted()).toEqual([Anna, Ben].sort());
  });

  test("stays on it after they're archived, also when it's changed", async () => {
    const { anna, group, Anna, Ben, read } = await flat();
    const body = itemized({ paidBy: Anna, items: [["Soup", 1000, [Anna, Ben]]] });
    const { id } = await anna.must("POST", group.path("/expenses"), body);
    await group.addPayment(Ben, Anna, 500);
    await anna.must("PATCH", group.path(`/members/${Ben}`), { archived: true });
    await anna.must("PUT", group.path(`/expenses/${id}`), { ...body, bill: await read(id), description: "Lunch" });
    expect((await read(id)).items[0].member_ids).toEqual([Anna, Ben].sort());
  });

  test("and deleted while it's being saved is reported like anyone who's gone", async () => {
    const { anna, group, Anna, Cleo } = await flat();
    const before = await groupRows(group.id);
    const { reply } = await sql.begin(async (tx) => {
      await tx`delete from members where id = ${Cleo}`;
      const reply = anna.send("POST", group.path("/expenses"), itemized({ paidBy: Anna, items: [["Soup", 100, [Anna, Cleo]]] }));
      await untilWaitingFor(tx);
      return { reply };
    });
    expect([(await reply).status, (await reply).data]).toEqual([400, { error: "One of the selected people no longer exists." }]);
    expect(await groupRows(group.id)).toMatchObject({ expenses: before.expenses, items: null });
  });
});

test("more than 1,000 items in a group, and more than 1,000 people on those of one expense", async () => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: Array.from({ length: 11 }, (_, i) => `P${i}`) });
  const everyone = Object.values(group.people);
  const items = Array.from({ length: 100 }, (_, i) => [`Item ${i}`, 100 + i, everyone] as [string, number, string[]]);
  const ids: string[] = [];
  for (let i = 0; i < 11; i++) ids.push(await group.addItemized({ paidBy: group.people.Anna, items }));
  const { expenses } = await group.state();
  expect(expenses.map((e) => e.id).toSorted()).toEqual(ids.toSorted());
  for (const e of expenses) expect(e.splits.reduce((a, s) => a + s.share_cents, 0)).toBe(14950);
  for (const id of [ids[0], ids[10]]) {
    const bill: SavedBill = await anna.must("GET", group.path(`/expenses/${id}/bill`));
    expect(bill.items.map((i) => i.name)).toEqual(items.map(([name]) => name));
    expect(bill.items.every((i) => i.member_ids.length === 12)).toBe(true);
  }
});

test("the group comes without items, so it's no larger for having them", async () => {
  const { anna, group, dinner } = await flat();
  await anna.must("POST", group.path("/expenses"), dinner());
  const { text } = await anna.send("GET", group.path("/state"));
  expect(text).not.toContain("Pasta");
  expect(text).not.toContain("tax_cents");
});
