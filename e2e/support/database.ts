import { SQL } from "bun";
import { stack } from "./fixtures";

/** Straight into the local database, as its owner. For the API tests only: Playwright runs on Node, which has no `bun`. */
export const sql = new SQL(stack.dbUrl, { max: 4 });

/** Everything stored for a group, to check that nothing in it changed. */
export async function groupRows(groupId: string) {
  const [row] = await sql`
    select (select to_jsonb(g) from groups g where g.id = ${groupId}) as "group",
           (select jsonb_agg(to_jsonb(m) order by m.id) from members m where m.group_id = ${groupId}) as members,
           (select jsonb_agg(to_jsonb(c) order by c.id) from categories c where c.group_id = ${groupId}) as categories,
           (select jsonb_agg(to_jsonb(e) order by e.id) from expenses e where e.group_id = ${groupId}) as expenses,
           (select jsonb_agg(to_jsonb(s) order by s.expense_id, s.member_id)
              from expense_splits s join expenses e on e.id = s.expense_id where e.group_id = ${groupId}) as splits,
           (select jsonb_agg(to_jsonb(p) order by p.id) from payments p where p.group_id = ${groupId}) as payments,
           (select jsonb_agg(to_jsonb(a) order by a.id) from activity a where a.group_id = ${groupId}) as activity`;
  return row as Record<string, unknown>;
}

export async function userId(email: string): Promise<string> {
  const [row] = await sql`select id from auth.users where email = ${email}`;
  return row.id;
}
