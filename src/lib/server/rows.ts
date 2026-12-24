import "server-only";
import { check } from "./check";
import { db } from "./supabase";

const PAGE = 1000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Ids come from URLs and request bodies; check before they reach Postgres, which errors on anything else. Only as Postgres writes them,
 * in lower case: it takes capitals for the same id, but file names in Storage and comparisons here don't.
 */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Order strings by code unit, which is also right for the timestamps and dates Postgres returns. */
export function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Every row of a table that belongs to one group, or only those about one expense, ordered by id. Leaves out deleted expenses
 * and payments: load them through here, so that they can't be counted by mistake.
 *
 * PostgREST silently caps a response at 1000 rows (or whatever the project sets), so this walks the table
 * by id until the exact count says nothing is left. Continuing after the last id seen, rather than by
 * offset, means rows added or deleted meanwhile can't shift others onto a page already read.
 */
export async function allGroupRows<T extends { id: string }>(
  table: "members" | "expenses" | "payments" | "comments",
  columns: string,
  groupId: string,
  expenseId?: string,
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    let page = db().from(table).select(columns, { count: "exact" }).eq("group_id", groupId).order("id").limit(PAGE);
    if (expenseId) page = page.eq("expense_id", expenseId);
    if (table === "expenses" || table === "payments") page = page.is("deleted_at", null);
    if (rows.length) page = page.gt("id", rows[rows.length - 1].id);
    const result = await page;
    const data = check(result) as unknown as T[];
    rows.push(...data);
    // `count` covers everything after the last id seen, before the cap. Without it, a short page can't be trusted.
    if (result.count === null || (data.length === 0 && result.count > 0)) throw new Error(`Could not load all ${table}.`);
    if (data.length >= result.count) return rows;
  }
}
