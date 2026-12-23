import { describe, expect, test } from "bun:test";
import { groupRows, sql, userId } from "../support/database";
import { newGroup, newUser, PASSWORD, stack } from "../support/fixtures";

/** What the database itself enforces, whatever the app does. */

const TABLES = ["settings", "groups", "members", "expenses", "expense_splits", "payments", "activity"];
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
    const splits = JSON.stringify(sharedBy.map((member_id) => ({ member_id, share_cents: 1000 / sharedBy.length })));
    return sql`select save_expense(${groupId}, ${id}, 'x', 1000, ${paidBy}, 'food', 'equal', '2026-01-01', null, ${splits}::text::jsonb)`;
  };

  test("an expense paid by someone in another group", async () => {
    const { a, b } = await twoGroups();
    const before = await groupRows(a.id);
    expect(await refusal(save(a.id, null, b.people.Ben, [a.people.Anna]))).toContain("expenses_payer_fkey");
    expect(await refusal(sql`insert into expenses (group_id, description, amount_cents, paid_by, split_type) values (${a.id}, 'x', 1, ${b.people.Ben}, 'equal')`)).toContain(
      "expenses_payer_fkey",
    );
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
    expect(await refusal(sql`update expenses set group_id = ${a.id} where id = ${id}`)).toContain("expenses_payer_fkey");
  });

  test("a payment from or to someone in another group", async () => {
    const { a, b } = await twoGroups();
    const pay = (from: string, to: string) => sql`insert into payments (group_id, from_member, to_member, amount_cents) values (${a.id}, ${from}, ${to}, 1)`;
    expect(await refusal(pay(b.people.Ben, a.people.Anna))).toContain("payments_from_fkey");
    expect(await refusal(pay(a.people.Anna, b.people.Ben))).toContain("payments_to_fkey");
  });

  test("anything without a group", async () => {
    const { a } = await twoGroups();
    expect(await refusal(save(null, null, a.people.Anna, [a.people.Anna]))).toContain("group_id");
    expect(await refusal(sql`insert into members (name) values ('Nobody')`)).toContain("group_id");
  });
});

test("shares that don't add up to the total are refused", async () => {
  const { a } = await twoGroups();
  const splits = JSON.stringify([{ member_id: a.people.Anna, share_cents: 999 }]);
  const saving = sql`select save_expense(${a.id}, null, 'x', 1000, ${a.people.Anna}, 'food', 'equal', '2026-01-01', null, ${splits}::text::jsonb)`;
  expect(await refusal(saving)).toContain("do not add up");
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
    expect(rows.map((r: { name: string }) => r.name)).toEqual(["create_group", "group_by_invite", "my_groups", "regenerate_invite", "save_expense"]);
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
