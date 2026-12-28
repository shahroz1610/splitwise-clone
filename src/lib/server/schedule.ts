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
import { changedSince, howItIs, readSeen, unseen } from "./seen";
import { db } from "./supabase";

interface Due {
  /** Ids of the new expenses. */
  created: string[];
  /** By schedule, why none could be made from it. */
  failed: Record<string, { code: string; message: string }>;
  /** There was too much for one go. */
  more: boolean;
}

/** Create the expenses that repeat and are due, see create_due_expenses in the database. `added` is a schedule someone just saved. */
export async function createDueExpenses(groupId: string, added?: { id: string; by: string }): Promise<Due> {
  const due = check(await timed("create_due_expenses rpc", db().rpc("create_due_expenses", { p_group_id: groupId }))) as Due;
  for (const [id, { code, message }] of Object.entries(due.failed)) console.error(`creating expenses from schedule ${id} failed: ${code} ${message}`);
  expensesRepeated(groupId, due.created, added);
  return due;
}

/**
 * Do that before showing or changing something that depends on it. Without anything due, which `getViewer` already knows, it costs
 * nothing. If it fails, the group is still there to see, and it's tried again next time.
 */
export async function catchUp({ group }: Viewer) {
  if (!group.hasDue) return;
  await createDueExpenses(group.id).catch((err) => console.error("creating repeating expenses failed", err));
}

/** What the database answers with while a change would lose something that's due, see require_created there. */
const STILL_DUE = "DUE01";
/** How long to go on creating what's due before a change. */
const CATCH_UP_LIMIT = 20_000;

/** What was due before a change couldn't be created. */
class StillDue extends HttpError {
  constructor(
    /** What went wrong the last time that was tried. Empty if there was no answer. */
    readonly failed: Due["failed"],
    /** From the database: which occurrences of the schedule it's about are missing. */
    readonly missing: string,
  ) {
    super(503, "Some repeating expenses that are due by now couldn't be added, so nothing was changed. Try again in a few minutes.");
  }
}

/** Make a change that must not lose what's due by now. All of that is created first, and if it can't be, the change isn't made. */
export async function afterDue<T extends { error: { code: string; details: string } | null }>(viewer: Viewer, change: () => PromiseLike<T>): Promise<T> {
  await catchUp(viewer);
  const deadline = Date.now() + CATCH_UP_LIMIT;
  for (let more = true, failed: Due["failed"] = {}; ; ) {
    const result = await change();
    if (result.error?.code !== STILL_DUE) return result;
    if (!more || Date.now() > deadline) throw new StillDue(failed, result.error.details);
    ({ more, failed } = await createDueExpenses(viewer.group.id).catch((err) => {
      console.error("creating repeating expenses failed", err);
      return { more: false, failed: {} };
    }));
  }
}

export async function loadSchedules(groupId: string): Promise<Schedule[]> {
  return check(await db().rpc("list_schedules", { p_group_id: groupId })) as Schedule[];
}

/** For Postgres these have no summer time, unlike for browsers. */
const NOT_FIXED: Record<string, string> = { CET: "Europe/Brussels", MET: "Europe/Brussels", EET: "Europe/Athens", WET: "Europe/Lisbon" };

function readTimeZone(value: unknown): string {
  try {
    // Postgres also takes things that aren't a time zone, such as "FOO+3", and reads the sign of offsets like "+05:30" the other way round.
    if (typeof value === "string" && /^[a-z]/i.test(value))
      return NOT_FIXED[value.toUpperCase()] ?? (new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone && value);
  } catch {}
  throw new HttpError(400, "Your browser's time zone isn't known here.");
}

/** For changing one, where it only matters if the one it has isn't known any more. */
function knownTimeZone(value: unknown): string | null {
  try {
    return readTimeZone(value);
  } catch {
    return null;
  }
}

/** Validate an expense that repeats, then add it (`id` is null) or change it for the occurrences still to come. */
export async function saveSchedule(id: string | null, body: Record<string, unknown>, viewer: Viewer) {
  if (id !== null && !isUuid(id)) throw new HttpError(404, "Repeating expense not found.");
  const { group, member } = viewer;
  if (body.split_type === "itemized") throw new HttpError(400, "An expense that repeats can't be split by item.");
  // Nobody is there to say what the rate is when the next one is due, and today's would be wrong by then.
  if (body.original != null) throw new HttpError(400, "An expense that repeats has to be in the group's currency.");
  const { kind, description, amount, payers, category, splitType, notes, shares } = readExpense(body, group.members, group.settings.currency);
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

  const described = describeExpense({ kind, description, amount_cents: amount }, group.settings.currency);
  const what = `${described}, ${frequencyLabel(frequency).toLowerCase()}`;
  const values = {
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
    p_time_zone: id === null ? readTimeZone(body.time_zone) : knownTimeZone(body.time_zone),
    p_actor_name: member.name,
    p_activity_message: `${id ? "Changed" : "Added"} the repeating ${what}`,
    p_seen: id && readSeen(body),
  };
  const save = () => db().rpc("save_schedule", values);
  // What's due by now is still made the way it was.
  const result = id === null ? await save() : await afterDue(viewer, save);
  if (result.error?.message.includes("not recognized")) throw new HttpError(400, "Your browser's time zone isn't known here.");
  const now = unseen<Pick<Schedule, "kind" | "description" | "amount_cents">>(result.error);
  if (now) throw changedSince(howItIs(describeExpense(now, group.settings.currency), described, "who paid, the split, the day or the notes"), now.updated_at);
  const saved = check(result) as string | null;
  if (!saved) throw new HttpError(404, "Repeating expense not found.");
  // The first one may be today, or earlier.
  await createDueExpenses(group.id, { id: saved, by: member.id }).catch((err) => console.error("creating repeating expenses failed", err));
  return { id: saved };
}

/** Errors of Postgres that pass: a lost connection, a deadlock, too much to do, a lock or time limit, a restart, a disk. */
const PASSES = /^(08|40|53|55|57|58)/;

/**
 * Stop a schedule. If what's due from it can't be created, and trying again won't help, someone can `giveUp` on that: otherwise it could never
 * be stopped. They're only asked after it has failed, and it's tried again before their answer counts.
 */
export async function stopSchedule(id: string, giveUp: boolean, viewer: Viewer) {
  if (!isUuid(id)) throw new HttpError(404, "Repeating expense not found.");
  const { group, member } = viewer;
  const stop = (p_give_up: boolean) => db().rpc("stop_schedule", { p_group_id: group.id, p_id: id, p_actor_name: member.name, p_give_up });
  const result = await afterDue(viewer, () => stop(false)).catch((err) => {
    if (!(err instanceof StillDue) || !err.failed[id] || PASSES.test(err.failed[id].code)) throw err;
    if (giveUp) return stop(true);
    const { p_count: count, p_since: since } = JSON.parse(err.missing) as { p_count: number; p_since: string };
    const what = count === 1 ? "An expense that's due by now" : `${count} expenses that are due by now`;
    throw new HttpError(409, `${what} couldn't be added.`, { code: "cannot_create", count, since });
  });
  const stopped = check(result) as boolean;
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
        const due = await createDueExpenses(id);
        created += due.created.length;
        more = due.more;
        if (!more && Object.keys(due.failed).length) failed++;
      }
    } catch (err) {
      failed++;
      console.error("creating repeating expenses failed", err);
    }
  }
  return { created, failed, left };
}
