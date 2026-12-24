import "server-only";
import { frequencyLabel, isFrequency, MAX_DAYS_BACK } from "../schedules";
import type { Schedule } from "../types";
import type { Viewer } from "./auth";
import { check } from "./check";
import { describeExpense, readExpense } from "./expense";
import { date, HttpError } from "./http";
import { timed } from "./http-timing";
import { expensesRepeated } from "./notify";
import { isUuid } from "./rows";
import { db } from "./supabase";

/** Create the expenses that repeat and are due, see create_due_expenses in the database. Returns how many it made. */
export async function createDueExpenses(groupId: string): Promise<number> {
  const ids = check(await timed("create_due_expenses rpc", db().rpc("create_due_expenses", { p_group_id: groupId }))) as string[];
  expensesRepeated(groupId, ids);
  return ids.length;
}

/**
 * Do that before showing or changing something that depends on it. Without anything due, which `getViewer` already knows, it costs
 * nothing. If it fails, the group is still there to see, and it's tried again next time.
 */
export async function catchUp({ group }: Viewer) {
  if (!group.hasDue) return;
  await createDueExpenses(group.id).catch((err) => console.error("creating repeating expenses failed", err));
}

export async function loadSchedules(groupId: string): Promise<Schedule[]> {
  return check(await db().rpc("list_schedules", { p_group_id: groupId })) as Schedule[];
}

function readTimeZone(value: unknown): string {
  try {
    // Postgres also takes things that aren't a time zone, such as "FOO+3".
    if (typeof value === "string" && value) return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone && value;
  } catch {}
  throw new HttpError(400, "Your browser's time zone isn't known here.");
}

/** Validate an expense that repeats, then add it (`id` is null) or change it for the occurrences still to come. */
export async function saveSchedule(id: string | null, body: Record<string, unknown>, viewer: Viewer) {
  if (id !== null && !isUuid(id)) throw new HttpError(404, "Repeating expense not found.");
  const { group, member } = viewer;
  const { kind, description, amount, payers, category, splitType, notes, shares } = readExpense(body, group.members);
  // Whoever left can stay on an old expense, but not on ones that don't exist yet.
  const used = shares.filter((s) => s.share_cents > 0);
  const former = [...payers, ...used].map((x) => group.members.get(x.member_id)!).find((m) => m.archived);
  if (former) throw new HttpError(400, `${former.name} is no longer in the group.`);
  const { frequency } = body;
  if (!isFrequency(frequency)) throw new HttpError(400, "Choose how often it repeats.");

  // When changing one, no date means that it stays as it is.
  const start = id !== null && body.date == null ? null : date(body.date, "Date");
  const end = body.end_date == null ? null : date(body.end_date, "End date");
  if (start && end && end < start) throw new HttpError(400, "The end date is before the first one.");
  if (id === null && Date.parse(start!) < Date.now() - (MAX_DAYS_BACK + 1) * 86_400_000) throw new HttpError(400, "The first one can be at most a year ago.");

  // What's due by now is still made the way it was.
  if (id !== null) await catchUp(viewer);
  const what = `${describeExpense({ kind, description, amount_cents: amount }, group.settings.currency)}, ${frequencyLabel(frequency).toLowerCase()}`;
  const result = await db().rpc("save_schedule", {
    p_group_id: group.id,
    p_id: id,
    p_kind: kind,
    p_description: description,
    p_amount_cents: amount,
    p_payers: payers,
    p_category: category,
    p_split_type: splitType,
    p_notes: notes,
    p_splits: used,
    p_frequency: frequency,
    p_date: start,
    p_end_date: end,
    p_time_zone: id === null ? readTimeZone(body.time_zone) : null,
    p_actor_name: member.name,
    p_activity_message: `${id ? "Changed" : "Added"} the repeating ${what}`,
  });
  if (result.error?.message.includes("not recognized")) throw new HttpError(400, "Your browser's time zone isn't known here.");
  const saved = check(result) as string | null;
  if (!saved) throw new HttpError(404, "Repeating expense not found.");
  // The first one may be today, or earlier.
  await catchUp({ ...viewer, group: { ...group, hasDue: true } });
  return { id: saved };
}

export async function stopSchedule(id: string, { group, member }: Viewer) {
  const stopped = isUuid(id) && check(await db().rpc("stop_schedule", { p_group_id: group.id, p_id: id, p_actor_name: member.name }));
  if (!stopped) throw new HttpError(404, "Repeating expense not found.");
}

/** For the daily run: every group with something due, one after the other. One that fails doesn't keep the rest from their turn. */
export async function createAllDueExpenses(deadline: number) {
  const groups = check(await db().rpc("groups_with_due_expenses")) as string[];
  let created = 0;
  let failed = 0;
  let left = groups.length;
  for (const id of groups) {
    if (Date.now() > deadline) break;
    left--;
    try {
      // More than one round if there's a lot to catch up on.
      for (let more = true; more && Date.now() < deadline; ) {
        const made = await createDueExpenses(id);
        created += made;
        more = made > 0;
      }
    } catch (err) {
      failed++;
      console.error("creating repeating expenses failed", err);
    }
  }
  return { created, failed, left };
}
