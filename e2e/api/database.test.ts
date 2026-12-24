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
  "comments",
  "receipt_photos",
  "schedules",
  "schedule_payers",
  "schedule_splits",
  "payments",
  "splitwise_rows",
  "reminders",
  "push_subscriptions",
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

  test.each(ROLES)("%s can't call any function", async (role) => {
    const rows = await sql`
      select p.proname as name, has_function_privilege(${role}, p.oid, 'execute') as allowed
        from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`;
    expect(rows.map((r: { name: string }) => r.name)).toEqual([
      "add_comment",
      "add_default_categories",
      "add_receipt_photo",
      "claim_reminder",
      "comment_counts",
      "create_due_expenses",
      "create_group",
      "deleted_items",
      "expense_sign",
      "group_by_invite",
      "groups_with_due_expenses",
      "has_due_expenses",
      "import_splitwise",
      "imported_rows",
      "is_live_session",
      "list_schedules",
      "local_date",
      "member_net",
      "members_with_history",
      "missing_occurrences",
      "my_groups",
      "next_occurrence",
      "occurrence_date",
      "push_targets",
      "receipt_photo_ids",
      "regenerate_invite",
      "remove_category",
      "remove_receipt_photo",
      "require_created",
      "save_expense",
      "save_push_subscription",
      "save_schedule",
      "schedule_is_due",
      "schedule_problem",
      "set_archived",
      "set_deleted",
      "stop_schedule",
      "unused_receipt_files",
    ]);
    expect(rows.filter((r: { allowed: boolean }) => r.allowed)).toEqual([]);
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
