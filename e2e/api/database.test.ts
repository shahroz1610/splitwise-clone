import { describe, expect, test } from "bun:test";
import { groupRows, sql, untilWaitingFor, userId } from "../support/database";
import { newGroup, newUser, PASSWORD, stack } from "../support/fixtures";

/** What the database itself enforces, whatever the app does. */

const TABLES = [
  "settings",
  "groups",
  "members",
  "categories",
  "expenses",
  "expense_payers",
  "expense_splits",
  "expense_items",
  "expense_item_people",
  "pick_links",
  "picks",
  "comments",
  "receipt_photos",
  "schedules",
  "schedule_payers",
  "schedule_splits",
  "payments",
  "payment_parts",
  "splitwise_rows",
  "reminders",
  "push_subscriptions",
  "scans",
  "upi_ids",
  "rate_lookups",
  "activity",
];
const ROLES = ["anon", "authenticated"];

async function twoGroups() {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const [a, b] = await Promise.all([newGroup(anna, { people: ["Ann"] }), newGroup(ben, { people: ["Bea"] })]);
  return { anna, a, b };
}

/** The message Postgres refuses a statement with. */
async function refusal(statement: PromiseLike<unknown>): Promise<string> {
  try {
    await statement;
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("The database accepted it.");
}

describe("rows that mix two groups are refused", () => {
  const save = (groupId: string | null, id: string | null, paidBy: string, sharedBy: string[]) => {
    const payers = JSON.stringify([{ member_id: paidBy, paid_cents: 1000 }]);
    const splits = JSON.stringify(sharedBy.map((member_id) => ({ member_id, share_cents: 1000 / sharedBy.length })));
    return sql`select save_expense(${groupId}, ${id}, 'expense', 'x', 1000, ${payers}::text::jsonb, 'food', 'equal', '2026-01-01', null, ${splits}::text::jsonb)`;
  };

  test("an expense paid by someone in another group", async () => {
    const { a, b } = await twoGroups();
    const own = await a.addExpense({ paidBy: a.people.Anna, among: [a.people.Ann] });
    const before = await groupRows(a.id);
    expect(await refusal(save(a.id, null, b.people.Ben, [a.people.Anna]))).toContain("expense_payers_member_fkey");
    expect(await refusal(save(a.id, own, b.people.Ben, [a.people.Anna]))).toContain("expense_payers_member_fkey");
    // Whichever group the row says it's in.
    for (const [group, key] of [
      [a.id, "expense_payers_member_fkey"],
      [b.id, "expense_payers_expense_fkey"],
    ]) {
      const paying = sql`insert into expense_payers (group_id, expense_id, member_id, paid_cents) values (${group}, ${own}, ${b.people.Ben}, 1)`;
      expect(await refusal(paying)).toContain(key);
    }
    expect(await groupRows(a.id)).toEqual(before);
  });

  test("saving an expense shared with someone in another group", async () => {
    const { a, b } = await twoGroups();
    const before = await groupRows(a.id);
    expect(await refusal(save(a.id, null, a.people.Anna, [a.people.Anna, b.people.Ben]))).toContain("outside the group");
    expect(await groupRows(a.id)).toEqual(before);
  });

  test("saving another group's expense as one's own", async () => {
    const { a, b } = await twoGroups();
    const id = await b.addExpense({ paidBy: b.people.Ben, among: [b.people.Bea] });
    const before = await groupRows(b.id);
    expect(await refusal(save(a.id, id, a.people.Anna, [a.people.Anna]))).toContain("not found");
    expect(await groupRows(b.id)).toEqual(before);
  });

  test("moving an expense to another group", async () => {
    const { a, b } = await twoGroups();
    const id = await b.addExpense({ paidBy: b.people.Ben, among: [b.people.Bea] });
    expect(await refusal(sql`update expenses set group_id = ${a.id} where id = ${id}`)).toContain("expense_payers_expense_fkey");
  });

  test("a payment from or to someone in another group", async () => {
    const { a, b } = await twoGroups();
    const pay = (from: string, to: string) => sql`insert into payments (group_id, from_member, to_member, amount_cents) values (${a.id}, ${from}, ${to}, 1)`;
    expect(await refusal(pay(b.people.Ben, a.people.Anna))).toContain("payments_from_fkey");
    expect(await refusal(pay(a.people.Anna, b.people.Ben))).toContain("payments_to_fkey");
  });

  test("a payment for an expense in another group", async () => {
    const { a, b } = await twoGroups();
    const [mine, theirs] = [await a.addExpense({ paidBy: a.people.Anna, among: [a.people.Ann] }), await b.addExpense({ paidBy: b.people.Ben, among: [b.people.Bea] })];
    const [myPayment, theirPayment] = [await a.addPayment(a.people.Ann, a.people.Anna, 1000), await b.addPayment(b.people.Bea, b.people.Ben, 1000)];
    const before = await Promise.all([groupRows(a.id), groupRows(b.id)]);
    const insert = (group: string, payment: string, expense: string) =>
      sql`insert into payment_parts (group_id, payment_id, expense_id, amount_cents) values (${group}, ${payment}, ${expense}, 1)`;
    expect(await refusal(insert(a.id, myPayment, theirs))).toContain("payment_parts_expense_fkey");
    expect(await refusal(insert(b.id, myPayment, theirs))).toContain("payment_parts_payment_fkey");
    expect(await refusal(insert(a.id, theirPayment, mine))).toContain("payment_parts_payment_fkey");
    const save = (id: string | null, expense: string) =>
      sql`select save_payment(${a.id}, ${id}, ${a.people.Ann}, ${a.people.Anna}, 1000, '2026-01-01', null, ${JSON.stringify([{ expense_id: expense, amount_cents: 1 }])}::text::jsonb, 'x', 'x') as id`;
    expect(await refusal(save(null, theirs))).toContain("payment_parts_expense_fkey");
    expect([...(await save(theirPayment, mine))]).toEqual([{ id: null }]);
    expect(await Promise.all([groupRows(a.id), groupRows(b.id)])).toEqual(before);
  });

  test("an expense under another group's category", async () => {
    const { a, b } = await twoGroups();
    const [{ id }] = await sql`insert into categories (group_id, label, icon, color, position) values (${b.id}, 'Theirs', 'tag', '#000000', 99) returning id`;
    const expense = await a.addExpense({ paidBy: a.people.Anna, among: [a.people.Ann] });
    expect(await refusal(sql`update expenses set category = ${id} where id = ${expense}`)).toContain("expenses_category_fkey");
  });

  test("an activity entry about something in another group, or about two things", async () => {
    const { a, b } = await twoGroups();
    const e = await b.addExpense({ paidBy: b.people.Ben, among: [b.people.Bea] });
    const p = await b.addPayment(b.people.Ben, b.people.Bea, 1);
    const log = (group: string, expense: string | null, payment: string | null) =>
      sql`insert into activity (group_id, kind, message, expense_id, payment_id) values (${group}, 'x', 'x', ${expense}, ${payment})`;
    expect(await refusal(log(a.id, e, null))).toContain("activity_expense_fkey");
    expect(await refusal(log(a.id, null, p))).toContain("activity_payment_fkey");
    expect(await refusal(log(b.id, e, p))).toContain("activity_one_item_check");
  });

  test("a link for picking, or what was picked, about something in another group or on another expense", async () => {
    const { a, b } = await twoGroups();
    const bill = (group: typeof a, who: string) => group.addItemized({ paidBy: who, items: [["Tea", 100, [who]]] });
    const [mine, another, theirs] = [await bill(a, a.people.Anna), await bill(a, a.people.Anna), await bill(b, b.people.Ben)];
    const item = async (expense: string) => (await sql`select id from expense_items where expense_id = ${expense}`)[0].id;
    const link = (group: string, expense: string, by: string | null) => sql`insert into pick_links (group_id, expense_id, made_by) values (${group}, ${expense}, ${by})`;
    expect(await refusal(link(a.id, theirs, null))).toContain("pick_links_expense_fkey");
    expect(await refusal(link(a.id, mine, b.people.Ben))).toContain("pick_links_member_fkey");
    await link(a.id, mine, a.people.Anna);
    await link(b.id, theirs, null);
    const pick = (group: string, expense: string, itemId: string, by: string) =>
      sql`insert into picks (group_id, expense_id, item_id, member_id) values (${group}, ${expense}, ${itemId}, ${by})`;
    expect(await refusal(pick(a.id, theirs, await item(theirs), a.people.Anna))).toContain("picks_link_fkey");
    expect(await refusal(pick(a.id, mine, await item(theirs), a.people.Anna))).toContain("picks_item_fkey");
    expect(await refusal(pick(a.id, mine, await item(another), a.people.Anna))).toContain("picks_item_fkey");
    expect(await refusal(pick(a.id, mine, await item(mine), b.people.Ben))).toContain("picks_member_fkey");
    await pick(a.id, mine, await item(mine), a.people.Anna);
  });

  test("a comment on or by something in another group", async () => {
    const { a, b } = await twoGroups();
    const [mine, theirs] = [await a.addExpense({ paidBy: a.people.Anna, among: [a.people.Ann] }), await b.addExpense({ paidBy: b.people.Ben, among: [b.people.Bea] })];
    const before = await Promise.all([groupRows(a.id), groupRows(b.id)]);
    const insert = (group: string, expense: string, member: string) =>
      sql`insert into comments (group_id, expense_id, member_id, body) values (${group}, ${expense}, ${member}, 'x')`;
    expect(await refusal(insert(a.id, theirs, a.people.Anna))).toContain("comments_expense_fkey");
    expect(await refusal(insert(a.id, mine, b.people.Ben))).toContain("comments_member_fkey");
    expect(await refusal(insert(b.id, theirs, a.people.Anna))).toContain("comments_member_fkey");
    expect(await refusal(sql`select add_comment(${a.id}, ${mine}, ${b.people.Ben}, 'x', 'x')`)).toContain("comments_member_fkey");
    expect([...(await sql`select add_comment(${a.id}, ${theirs}, ${a.people.Anna}, 'x', 'x') as id`)]).toEqual([{ id: null }]);
    expect(await Promise.all([groupRows(a.id), groupRows(b.id)])).toEqual(before);
  });

  test("an item on an expense in another group, or with someone in another group on it", async () => {
    const { a, b } = await twoGroups();
    const [mine, theirs] = [
      await a.addItemized({ paidBy: a.people.Anna, items: [["Tea", 100, [a.people.Ann]]] }),
      await b.addItemized({ paidBy: b.people.Ben, items: [["Soup", 100, [b.people.Bea]]] }),
    ];
    const itemOf = async (id: string) => (await sql`select id from expense_items where expense_id = ${id}`)[0].id as string;
    const [myItem, theirItem] = [await itemOf(mine), await itemOf(theirs)];
    const before = await Promise.all([groupRows(a.id), groupRows(b.id)]);
    const add = sql`insert into expense_items (group_id, expense_id, position, name, amount_cents) values (${a.id}, ${theirs}, 2, 'x', 1)`;
    expect(await refusal(add)).toContain("expense_items_expense_fkey");
    const put = (group: string, item: string, member: string) => sql`insert into expense_item_people (group_id, item_id, member_id) values (${group}, ${item}, ${member})`;
    expect(await refusal(put(a.id, theirItem, a.people.Anna))).toContain("expense_item_people_item_fkey");
    expect(await refusal(put(a.id, myItem, b.people.Ben))).toContain("expense_item_people_member_fkey");
    expect(await refusal(put(b.id, myItem, b.people.Ben))).toContain("expense_item_people_item_fkey");
    expect([...(await sql`select expense_bill(${a.id}, ${theirs}) as bill`)]).toEqual([{ bill: null }]);
    expect(await Promise.all([groupRows(a.id), groupRows(b.id)])).toEqual(before);
  });

  test("a photo on an expense in another group", async () => {
    const { a, b } = await twoGroups();
    const [mine, theirs] = [await a.addExpense({ paidBy: a.people.Anna, among: [a.people.Ann] }), await b.addExpense({ paidBy: b.people.Ben, among: [b.people.Bea] })];
    const id = crypto.randomUUID();
    await sql`select add_receipt_photo(${b.id}, ${theirs}, ${id}, gen_random_uuid(), 'image/png', 'x')`;
    const before = await Promise.all([groupRows(a.id), groupRows(b.id)]);
    const insert = sql`insert into receipt_photos (id, group_id, expense_id, slot, file, content_type) values (gen_random_uuid(), ${a.id}, ${theirs}, 2, gen_random_uuid(), 'image/png')`;
    expect(await refusal(insert)).toContain("receipt_photos_expense_fkey");
    expect([...(await sql`select add_receipt_photo(${a.id}, ${theirs}, gen_random_uuid(), gen_random_uuid(), 'image/png', 'x') as done`)]).toEqual([{ done: null }]);
    for (const expense of [mine, theirs]) {
      expect([...(await sql`select remove_receipt_photo(${a.id}, ${expense}, ${id}, 'x') as done`)]).toEqual([{ done: null }]);
    }
    expect(await Promise.all([groupRows(a.id), groupRows(b.id)])).toEqual(before);
  });

  test("deleting or restoring something in another group", async () => {
    const { a, b } = await twoGroups();
    const e = await b.addExpense({ paidBy: b.people.Ben, among: [b.people.Bea] });
    const p = await b.addPayment(b.people.Ben, b.people.Bea, 1);
    const set = async (group: string, expense: string | null, payment: string | null, deleted: boolean) =>
      (await sql`select set_deleted(${group}, ${expense}, ${payment}, ${deleted}, 'x', 'x') as done`)[0].done;
    for (const deleted of [true, false]) {
      const before = await Promise.all([groupRows(a.id), groupRows(b.id)]);
      expect([await set(a.id, e, null, deleted), await set(a.id, null, p, deleted), await set(a.id, null, null, deleted)]).toEqual([false, false, false]);
      expect(await Promise.all([groupRows(a.id), groupRows(b.id)])).toEqual(before);
      expect([await set(b.id, e, null, deleted), await set(b.id, null, p, deleted)]).toEqual([true, true]);
    }
  });

  test("anything without a group", async () => {
    const { a } = await twoGroups();
    expect(await refusal(save(null, null, a.people.Anna, [a.people.Anna]))).toContain("group_id");
    expect(await refusal(sql`insert into members (name) values ('Nobody')`)).toContain("group_id");
  });
});

test("shares or payers that don't add up to the total are refused", async () => {
  const { a } = await twoGroups();
  const save = (payers: number[], shares: number[]) => {
    const people = [a.people.Anna, a.people.Ann];
    const paid = JSON.stringify(payers.map((paid_cents, i) => ({ member_id: people[i], paid_cents })));
    const splits = JSON.stringify(shares.map((share_cents, i) => ({ member_id: people[i], share_cents })));
    return sql`select save_expense(${a.id}, null, 'expense', 'x', 1000, ${paid}::text::jsonb, 'food', 'equal', '2026-01-01', null, ${splits}::text::jsonb)`;
  };
  await save([999, 1], [1, 999]);
  const before = await groupRows(a.id);
  expect(await refusal(save([1000], [999]))).toContain("Splits (999) do not add up");
  expect(await refusal(save([600, 399], [1000]))).toContain("Payers (999) do not add up");
  expect(await refusal(save([600, 401], [1000]))).toContain("Payers (1001) do not add up");
  expect(await refusal(save([], [1000]))).toContain("Payers (0) do not add up");
  expect(await refusal(save([1000, 0], [1000]))).toContain("expense_payers_paid_cents_check");
  expect(await groupRows(a.id)).toEqual(before);
});

describe("items", () => {
  type Item = { id?: string; name?: string; amount_cents: number; member_ids: string[] };
  const save = (groupId: string, split: string, shares: Record<string, number>, items: Item[] | null, { tax = 0, kind = "expense", id = null as string | null } = {}) => {
    const cents = Object.values(shares).reduce((x, y) => x + y, 0);
    const [payer] = Object.keys(shares);
    const bill = items && JSON.stringify({ items: items.map((i) => ({ name: "x", ...i })), tax_cents: tax });
    return sql`
      select save_expense(${groupId}, ${id}, ${kind}, 'x', ${cents}, ${JSON.stringify([{ member_id: payer, paid_cents: cents }])}::text::jsonb, 'food', ${split}, '2026-01-01', null,
        ${JSON.stringify(Object.entries(shares).map(([member_id, share_cents]) => ({ member_id, share_cents })))}::text::jsonb, p_bill => ${bill}::text::jsonb) as id`;
  };

  test("have to match the shares and the total, or nothing is saved", async () => {
    const { a } = await twoGroups();
    const { Anna, Ann } = a.people;
    const [{ id }] = await save(a.id, "itemized", { [Anna]: 60, [Ann]: 50 }, [{ amount_cents: 100, member_ids: [Anna, Ann] }], { tax: 10 });
    const before = await groupRows(a.id);
    const both = [{ amount_cents: 100, member_ids: [Anna, Ann] }];
    const half = { [Anna]: 50, [Ann]: 50 };
    for (const [statement, reason] of [
      [save(a.id, "itemized", { [Anna]: 50, [Ann]: 49 }, both), "Items (100) do not add up"],
      [save(a.id, "itemized", half, both, { tax: 1, id }), "Items (101) do not add up"],
      [save(a.id, "itemized", { [Anna]: 100 }, both), "not between the people on the items"],
      [save(a.id, "itemized", half, [{ amount_cents: 100, member_ids: [Anna] }]), "not between the people on the items"],
      [save(a.id, "itemized", half, [...both, { amount_cents: 0, member_ids: [Anna] }]), "expense_items_amount_cents_check"],
      [save(a.id, "itemized", { [Anna]: 101, [Ann]: 0 }, [...both, { amount_cents: 1, member_ids: [] }]), "nobody on it"],
      [save(a.id, "itemized", half, [{ amount_cents: 100, member_ids: [Anna, Ann, Ann] }]), "expense_item_people_pkey"],
      [save(a.id, "itemized", half, [{ ...both[0], name: "" }]), "expense_items_name_check"],
      [save(a.id, "itemized", half, [{ ...both[0], amount_cents: 101 }], { tax: -1 }), "expenses_tax_cents_check"],
      [
        save(
          a.id,
          "itemized",
          { [Anna]: 101 },
          Array.from({ length: 101 }, () => ({ amount_cents: 1, member_ids: [Anna] })),
        ),
        "expense_items_position_check",
      ],
      [save(a.id, "itemized", half, both, { kind: "income" }), "expenses_itemized_check"],
      [save(a.id, "itemized", half, null, { id }), "Items have to come with"],
      [save(a.id, "equal", half, both, { id }), "Items have to come with"],
    ] as const)
      expect(await refusal(statement)).toContain(reason);
    expect(await refusal(sql`update expenses set split_type = 'equal' where id = ${id}`)).toContain("expenses_itemized_check");
    expect(
      await refusal(sql`insert into schedules (group_id, kind, description, amount_cents, category, split_type, frequency, start_date, time_zone)
      values (${a.id}, 'expense', 'x', 1, 'food', 'itemized', 'weekly', '2026-01-01', 'UTC')`),
    ).toContain("schedules_split_type_check");
    expect(await groupRows(a.id)).toEqual(before);
  });

  test("go when an app version that doesn't know about them changes the expense", async () => {
    const { a } = await twoGroups();
    const { Anna, Ann } = a.people;
    const id = await a.addItemized({ paidBy: Anna, items: [["Soup", 700, [Anna, Ann]]], tax: 10, tip: 70, discount: 20 });
    // Exactly the names that version sends, over the same API.
    const res = await fetch(`${stack.apiUrl}/rest/v1/rpc/save_expense`, {
      method: "POST",
      headers: { apikey: stack.serviceRoleKey, authorization: `Bearer ${stack.serviceRoleKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        p_group_id: a.id,
        p_id: id,
        p_kind: "expense",
        p_description: "Dinner",
        p_amount_cents: 1000,
        p_payers: [{ member_id: Anna, paid_cents: 1000 }],
        p_category: "food",
        p_split_type: "exact",
        p_expense_date: "2026-01-01",
        p_notes: null,
        p_splits: [{ member_id: Ann, share_cents: 1000, input_value: 10 }],
        p_activity_kind: "expense_updated",
        p_activity_message: "Updated",
        p_actor_name: "Anna",
        p_activity_amount_cents: 1000,
      }),
    });
    expect([res.status, await res.json()]).toEqual([200, id]);
    expect(await groupRows(a.id)).toMatchObject({ items: null, item_people: null, expenses: [{ split_type: "exact", tax_cents: 0, tip_cents: 0, discount_cents: 0 }] });
  });
});

test("an expense is either an expense or income, and its amount is positive", async () => {
  const { a } = await twoGroups();
  const id = await a.addExpense({ paidBy: a.people.Anna, among: [a.people.Ann] });
  expect(await refusal(sql`update expenses set kind = 'refund' where id = ${id}`)).toContain("expenses_kind_check");
  expect(await refusal(sql`update expenses set kind = null where id = ${id}`)).toContain("kind");
  expect(await refusal(sql`update expenses set kind = 'income', amount_cents = -1000 where id = ${id}`)).toContain("expenses_amount_cents_check");
});

describe("categories", () => {
  const filedUnder = async (id: string) => (await sql`select category from expenses where id = ${id}`)[0].category;
  /** One person who both paid all of it and has the whole share. */
  const alone = (memberId: string) => JSON.stringify([{ member_id: memberId, share_cents: 1000, paid_cents: 1000 }]);

  test("names are unique in a group, whatever the case, and have 1 to 40 characters", async () => {
    const { a } = await twoGroups();
    const add = (label: string) => sql`insert into categories (group_id, label, icon, color, position) values (${a.id}, ${label}, 'tag', '#000000', 99)`;
    expect(await refusal(add("GROCERIES"))).toContain("categories_label_idx");
    expect(await refusal(add(""))).toContain("categories_label_check");
    expect(await refusal(add("x".repeat(41)))).toContain("categories_label_check");
  });

  test("one in use can't just be deleted, and General never goes away", async () => {
    const { a } = await twoGroups();
    await a.addExpense({ paidBy: a.people.Anna, among: [a.people.Ann] });
    expect(await refusal(sql`delete from categories where group_id = ${a.id} and id = 'food'`)).toContain("expenses_category_fkey");
    expect(await refusal(sql`select remove_category(${a.id}, 'general', 'Anna')`)).toContain("can't be removed");
  });

  test("removing one leaves other groups' expenses alone", async () => {
    const { a, b } = await twoGroups();
    const [mine, theirs] = [await a.addExpense({ paidBy: a.people.Anna, among: [a.people.Ann] }), await b.addExpense({ paidBy: b.people.Ben, among: [b.people.Bea] })];
    const before = await groupRows(b.id);
    await sql`select remove_category(${a.id}, 'food', 'Anna')`;
    expect([await filedUnder(mine), await filedUnder(theirs)]).toEqual(["general", "food"]);
    expect(await groupRows(b.id)).toEqual(before);
  });

  test("an expense saved while its category is being removed ends up under General", async () => {
    const { a } = await twoGroups();
    const saving = await sql.begin(async (tx) => {
      await tx`select remove_category(${a.id}, 'food', 'Anna')`;
      // Has to wait for the removal. Wrapped, so that returning it doesn't wait for it in here.
      const save =
        sql`select save_expense(${a.id}, null, 'expense', 'x', 1000, ${alone(a.people.Anna)}::text::jsonb, 'food', 'equal', '2026-01-01', null, ${alone(a.people.Anna)}::text::jsonb) as id`.execute();
      await untilWaitingFor(tx);
      return { save };
    });
    const [{ id }] = await saving.save;
    expect(await filedUnder(id)).toBe("general");
  });

  test("removing a category waits for an expense that's being saved with it, and moves that too", async () => {
    const { a } = await twoGroups();
    const { id, removal } = await sql.begin(async (tx) => {
      const [saved] =
        await tx`select save_expense(${a.id}, null, 'expense', 'x', 1000, ${alone(a.people.Anna)}::text::jsonb, 'food', 'equal', '2026-01-01', null, ${alone(a.people.Anna)}::text::jsonb) as id`;
      const removal = sql`select remove_category(${a.id}, 'food', 'Anna') as moved`.execute();
      await untilWaitingFor(tx);
      return { id: saved.id, removal: { done: removal } };
    });
    expect((await removal.done)[0].moved).toBe(1);
    expect(await filedUnder(id)).toBe("general");
  });
});

test("one account can't be two people in a group", async () => {
  const { anna, a } = await twoGroups();
  const id = await userId(anna.email);
  expect(await refusal(sql`update members set auth_user_id = ${id} where id = ${a.people.Ann}`)).toContain("members_group_id_auth_user_id_key");
});

describe("only the server's role gets in", () => {
  const as = (role: string, statement: string) =>
    sql.begin(async (tx) => {
      await tx.unsafe(`set local role ${role}`);
      return tx.unsafe(statement);
    });

  test.each(ROLES.flatMap((role) => TABLES.map((table) => [role, table])))("%s has no access to %s", async (role, table) => {
    const [{ allowed }] = await sql`
      select array_agg(p) filter (where has_table_privilege(${role}, ${`public.${table}`}, p)) as allowed
        from unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p`;
    expect(allowed).toBeNull();
    expect(await refusal(as(role, `select * from ${table}`))).toContain("permission denied");
    const [{ rls }] = await sql`select relrowsecurity as rls from pg_class where oid = ${`public.${table}`}::regclass`;
    expect(rls).toBe(true);
  });

  test("the list of tables above is complete", async () => {
    const rows = await sql`select tablename from pg_tables where schemaname = 'public' order by 1`;
    expect(rows.map((r: { tablename: string }) => r.tablename)).toEqual(TABLES.toSorted());
  });

  test.each(ROLES)("%s can't call any function, except that signed-in ones can ask what they may listen to", async (role) => {
    const rows = await sql`
      select p.proname as name, has_function_privilege(${role}, p.oid, 'execute') as allowed
        from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`;
    expect(rows.map((r: { name: string }) => r.name)).toEqual([
      "add_comment",
      "add_default_categories",
      "add_expense",
      "add_receipt_photo",
      "check_original",
      "check_part",
      "claim_rate",
      "claim_reminder",
      "claim_scan",
      "comment_counts",
      "converted_cents",
      "create_due_expenses",
      "create_group",
      "currency_decimals",
      "cut_part",
      "deleted_items",
      "drop_item_picks",
      "end_pick_link",
      "expense_bill",
      "expense_debts",
      "expense_picks",
      "expense_sign",
      "fit_changed_payment",
      "fit_parts",
      "group_by_invite",
      "groups_with_due_expenses",
      "has_due_expenses",
      "import_splitwise",
      "imported_rows",
      "is_live_session",
      "keep_currency",
      "list_schedules",
      "local_date",
      "lock_currency",
      "lock_expenses",
      "lock_pickers",
      "lock_pickers_first",
      "make_pick_link",
      "may_listen",
      "member_net",
      "member_upi_id",
      "members_with_history",
      "missing_occurrences",
      "my_groups",
      "next_occurrence",
      "note_link",
      "occurrence_date",
      "open_pick_link",
      "part_room",
      "picks_by_person",
      "push_targets",
      "quoted_list",
      "receipt_photo_ids",
      "regenerate_invite",
      "remove_category",
      "remove_pick_link",
      "remove_receipt_photo",
      "require_created",
      "require_seen",
      "save_expense",
      "save_payment",
      "save_picked_expense",
      "save_picks",
      "save_push_subscription",
      "save_schedule",
      "save_upi_id",
      "schedule_is_due",
      "schedule_problem",
      "set_archived",
      "set_deleted",
      "shared_bill",
      "stop_schedule",
      "tell_listeners",
      "unused_receipt_files",
    ]);
    expect(rows.flatMap((r: { name: string; allowed: boolean }) => (r.allowed ? [r.name] : []))).toEqual(role === "authenticated" ? ["may_listen"] : []);
  });

  test("the public key gets nothing over REST, signed in or not", async () => {
    const { anna } = await twoGroups();
    const auth = await fetch(`${stack.apiUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: stack.anonKey, "content-type": "application/json" },
      body: JSON.stringify({ email: anna.email, password: PASSWORD }),
    });
    const { access_token } = (await auth.json()) as { access_token: string };
    expect(access_token).toBeString();
    for (const token of [stack.anonKey, access_token]) {
      for (const path of [...TABLES, "rpc/group_by_invite?p_invite_code=x"]) {
        const res = await fetch(`${stack.apiUrl}/rest/v1/${path}`, { headers: { apikey: stack.anonKey, authorization: `Bearer ${token}` } });
        expect([401, 403], `${path}: ${res.status}`).toContain(res.status);
      }
    }
  });
});
