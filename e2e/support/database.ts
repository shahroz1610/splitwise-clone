import { SQL } from "bun";
import { stack } from "./fixtures";

/**
 * Straight into the local database, as its owner. For the API tests only: Playwright runs on Node, which has no `bun`. Four tests run
 * at a time, and one about waiting needs three connections. With fewer than twelve, they can hold each other up for good.
 */
export const sql = new SQL(stack.dbUrl, { max: 12 });

/** Everything stored for a group, to check that nothing in it changed. */
export async function groupRows(groupId: string) {
  const [row] = await sql`
    select (select to_jsonb(g) from groups g where g.id = ${groupId}) as "group",
           (select jsonb_agg(to_jsonb(m) order by m.id) from members m where m.group_id = ${groupId}) as members,
           (select jsonb_agg(to_jsonb(c) order by c.id) from categories c where c.group_id = ${groupId}) as categories,
           (select jsonb_agg(to_jsonb(e) order by e.id) from expenses e where e.group_id = ${groupId}) as expenses,
           (select jsonb_agg(to_jsonb(p) order by p.expense_id, p.member_id) from expense_payers p where p.group_id = ${groupId}) as payers,
           (select jsonb_agg(to_jsonb(s) order by s.expense_id, s.member_id)
              from expense_splits s join expenses e on e.id = s.expense_id where e.group_id = ${groupId}) as splits,
           (select jsonb_agg(to_jsonb(i) order by i.id) from expense_items i where i.group_id = ${groupId}) as items,
           (select jsonb_agg(to_jsonb(p) order by p.item_id, p.member_id) from expense_item_people p where p.group_id = ${groupId}) as item_people,
           (select jsonb_agg(to_jsonb(l) order by l.expense_id) from pick_links l where l.group_id = ${groupId}) as pick_links,
           (select jsonb_agg(to_jsonb(p) order by p.item_id, p.member_id) from picks p where p.group_id = ${groupId}) as picks,
           (select jsonb_agg(to_jsonb(c) order by c.id) from comments c where c.group_id = ${groupId}) as comments,
           (select jsonb_agg(to_jsonb(p) order by p.id) from receipt_photos p where p.group_id = ${groupId}) as photos,
           (select jsonb_agg(to_jsonb(s) order by s.id) from schedules s where s.group_id = ${groupId}) as schedules,
           (select jsonb_agg(to_jsonb(p) order by p.schedule_id, p.member_id) from schedule_payers p where p.group_id = ${groupId}) as schedule_payers,
           (select jsonb_agg(to_jsonb(s) order by s.schedule_id, s.member_id) from schedule_splits s where s.group_id = ${groupId}) as schedule_splits,
           (select jsonb_agg(to_jsonb(p) order by p.id) from payments p where p.group_id = ${groupId}) as payments,
           (select jsonb_agg(to_jsonb(x) order by x.payment_id, x.expense_id) from payment_parts x where x.group_id = ${groupId}) as payment_parts,
           (select jsonb_agg(to_jsonb(r) order by r.row_key) from splitwise_rows r where r.group_id = ${groupId}) as splitwise_rows,
           (select jsonb_agg(to_jsonb(r) order by r.from_member, r.to_member) from reminders r where r.group_id = ${groupId}) as reminders,
           (select jsonb_agg(to_jsonb(a) order by a.id) from activity a where a.group_id = ${groupId}) as activity`;
  return row as Record<string, unknown>;
}

/** Wait until some statement is held up by the transaction `tx`. */
export async function untilWaitingFor(tx: typeof sql) {
  const [{ pid }] = await tx`select pg_backend_pid() as pid`;
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await Bun.sleep(20)) {
    const [{ waiting }] = await sql`select exists (select 1 from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))) as waiting`;
    if (waiting) return;
  }
  throw new Error("Nothing had to wait.");
}

/**
 * Add something to the database for a while, in a schema of its own, whose name `statements` gets. Never add to `public` or `auth`: tests
 * that run at the same time list or copy what's in there. Returns how to remove it again.
 */
export async function addMeanwhile(statements: (schema: string) => string) {
  const schema = `test_${crypto.randomUUID().replaceAll("-", "")}`;
  // Sent together, so it's all or nothing.
  await sql.unsafe(`create schema ${schema}; ${statements(schema)}`).simple();
  return () => sql.unsafe(`drop schema ${schema} cascade`);
}

export async function userId(email: string): Promise<string> {
  const [row] = await sql`select id from auth.users where email = ${email}`;
  return row.id;
}
