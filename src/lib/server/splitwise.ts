import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { pickColor } from "../categories";
import { type ImportedRow, MAX_IMPORT_BYTES, matchCategory, parseSplitwise, type SplitwiseFile, suggestPerson } from "../splitwise";
import type { ImportPreview, ImportResult } from "../types";
import type { Viewer } from "./auth";
import { check } from "./check";
import { HttpError, str } from "./http";
import { compare, isUuid } from "./rows";
import { loadCategories, loadLedger } from "./state";
import { db } from "./supabase";

interface KeyedRow extends ImportedRow {
  hash: string;
}

/** Read the file, always here: what the browser showed isn't trusted. */
function readFile(csv: unknown, currency: string): Omit<SplitwiseFile, "rows"> & { rows: KeyedRow[] } {
  if (typeof csv !== "string" || !csv) throw new HttpError(400, "Choose a file.");
  if (Buffer.byteLength(csv) > MAX_IMPORT_BYTES) throw new HttpError(413, "This file is too big. It can have at most 2 MB.");
  const file = parseSplitwise(csv, currency);
  if (!file.ok) throw new HttpError(400, file.error);
  return { ...file, rows: file.rows.map((r) => ({ ...r, hash: createHash("sha256").update(r.key).digest("hex") })) };
}

/** The rows a group has already, by key: the expense or payment each became, and whether that's deleted. */
async function loadImported(groupId: string) {
  return new Map(Object.entries(check(await db().rpc("imported_rows", { p_group_id: groupId })) as Record<string, { id: string; deleted: boolean }>));
}

/** Which columns the new rows are about. The others don't have to be matched to anyone. */
const usedColumns = (rows: ImportedRow[]) => new Set(rows.flatMap((r) => [...r.paid, ...r.shares].map((p) => p.column)));

/** An expense or payment the group has, in the terms of a row. */
interface Existing {
  id: string;
  type: ImportedRow["type"];
  date: string;
  cents: number;
  description: string;
  /** What it changes for each person. */
  net: Map<string, number>;
}

function existing({ expenses, payments }: Awaited<ReturnType<typeof loadLedger>>): Existing[] {
  const net = (changes: [string, number][]) => {
    const all = new Map<string, number>();
    for (const [id, cents] of changes) all.set(id, (all.get(id) ?? 0) + cents);
    return all;
  };
  return [
    ...expenses.map((e) => {
      const sign = e.kind === "income" ? -1 : 1;
      const changes = [...e.payers.map((p) => [p.member_id, sign * p.paid_cents]), ...e.splits.map((s) => [s.member_id, -sign * s.share_cents])] as [string, number][];
      return { id: e.id, type: e.kind, date: e.expense_date, cents: e.amount_cents, description: e.description, net: net(changes) };
    }),
    ...payments.map((p) => {
      const changes: [string, number][] = [
        [p.from_member, p.amount_cents],
        [p.to_member, -p.amount_cents],
      ];
      return { id: p.id, type: "payment" as const, date: p.payment_date, cents: p.amount_cents, description: p.note || "Payment", net: net(changes) };
    }),
  ];
}

/**
 * The lines of rows that may be something the group has: someone may have typed it in, or changed or renamed something on Splitwise, which
 * makes it another row. Either the date, amount and description are the same, or the amount and what it changes for people. Of several rows
 * of the second kind, such as the rent of each month, it's only the one with the closest date, and another one for each
 * thing the group has. `people` is who a column probably is.
 */
function findSimilar(rows: ImportedRow[], others: Existing[], people: (string | null)[]): Set<number> {
  const text = (r: ImportedRow | Existing) => JSON.stringify([r.type, r.date, r.cents, r.type === "payment" ? "" : r.description.toLowerCase()]);
  const shape = (cents: number, net: number[]) => JSON.stringify([cents, net.filter(Boolean).toSorted((a, b) => a - b)]);
  const there = new Set(others.map(text));
  const similar = new Set(rows.filter((r) => there.has(text(r))).map((r) => r.line));

  const byShape = Map.groupBy(rows, (r) =>
    shape(
      r.cents,
      r.net.map((n) => n.cents),
    ),
  );
  const day = new Map(rows.map((r) => [r, Date.parse(r.date)]));
  const taken = new Set<ImportedRow>();
  for (const e of others) {
    const date = Date.parse(e.date);
    let closest: ImportedRow | null = null;
    let distance = Number.POSITIVE_INFINITY;
    for (const r of byShape.get(shape(e.cents, [...e.net.values()])) ?? []) {
      const d = Math.abs(day.get(r)! - date);
      if (d < distance && !taken.has(r) && r.net.every((n) => !people[n.column] || e.net.get(people[n.column]!) === n.cents)) [closest, distance] = [r, d];
    }
    if (closest) taken.add(closest);
  }
  for (const r of taken) similar.add(r.line);
  return similar;
}

/** How many of the rows that are no longer in the file the preview shows. */
const EXAMPLES = 5;

/** Say what importing a file would do, without changing anything. */
export async function previewImport(body: Record<string, unknown>, { group }: Viewer): Promise<ImportPreview> {
  const file = readFile(body.csv, group.settings.currency);
  const [imported, ledger, categories] = await Promise.all([loadImported(group.id), loadLedger(group.id), loadCategories(group.id)]);
  const fresh = file.rows.filter((r) => !imported.has(r.hash));

  const active = [...group.members.values()].filter((m) => !m.archived);
  const suggested = file.people.map((name) => suggestPerson(name, active)?.id ?? null);
  // What's from a row in this file is that row, and no other.
  const inFile = new Set(file.rows.map((r) => imported.get(r.hash)?.id));
  const others = existing(ledger).filter((e) => !inFile.has(e.id));
  const similar = findSimilar(fresh, others, suggested);
  const fromFile = new Set([...imported.values()].map((r) => r.id));
  const missing = others.filter((e) => fromFile.has(e.id)).sort((a, b) => compare(b.date, a.date));
  return {
    people: file.people.map((name, i) => ({
      name,
      // Two columns for one person can't both be right.
      member_id: suggested[i] && suggested.indexOf(suggested[i]) === suggested.lastIndexOf(suggested[i]) ? suggested[i] : null,
    })),
    rows: fresh.map((r) => ({
      line: r.line,
      date: r.date,
      description: r.description,
      cents: r.cents,
      type: r.type,
      category: matchCategory(r.category, categories),
      assumed: r.assumed,
      similar: similar.has(r.line),
      net: r.net,
    })),
    already: file.rows.length - fresh.length,
    already_deleted: file.rows.filter((r) => imported.get(r.hash)?.deleted).length,
    missing: { count: missing.length, examples: missing.slice(0, EXAMPLES).map(({ date, description, cents }) => ({ date, description, cents })) },
    skipped: file.skipped,
    problems: file.problems,
    totals_differ: file.totalsDiffer,
  };
}

/** Who each used column is: someone in the group, or a new person. */
function readPeople(value: unknown, file: SplitwiseFile, used: Set<number>, { group }: Viewer) {
  const list = Array.isArray(value) ? value : [];
  const members = [...group.members.values()];
  const ids = new Map<number, string>();
  const added: { id: string; name: string; color: string }[] = [];
  for (const column of used) {
    const person = (list[column] ?? {}) as { member_id?: unknown; name?: unknown };
    const label = file.people[column];
    if (person.member_id != null) {
      const member = isUuid(person.member_id) ? group.members.get(person.member_id) : undefined;
      if (!member) throw new HttpError(400, `The person chosen for ${label} isn't in the group.`);
      if (member.archived) throw new HttpError(400, `${member.name} is no longer in the group. Restore them under Balances first.`);
      if ([...ids.values()].includes(member.id)) throw new HttpError(400, `${member.name} is chosen twice. Each person in the file has to be someone else.`);
      ids.set(column, member.id);
    } else {
      if (person.name == null) throw new HttpError(400, `Choose who ${label} is.`);
      const name = str(person.name, "Name", { max: 60 });
      if ([...members, ...added].some((m) => m.name.toLowerCase() === name.toLowerCase()))
        throw new HttpError(409, `${name} is already in the group. Choose them, or give the new person another name.`);
      const id = randomUUID();
      added.push({ id, name, color: pickColor([...members, ...added]) });
      ids.set(column, id);
    }
  }
  return { ids, added };
}

/** Import what's new in a file: all of it or nothing. */
export async function importFile(body: Record<string, unknown>, viewer: Viewer): Promise<ImportResult> {
  const { group, member } = viewer;
  const file = readFile(body.csv, group.settings.currency);
  const [imported, categories] = await Promise.all([loadImported(group.id), loadCategories(group.id)]);
  const leaveOut = body.leave_out ?? [];
  const lines = new Set<unknown>(file.rows.map((r) => r.line));
  if (!Array.isArray(leaveOut) || !leaveOut.every((line) => lines.has(line))) throw new HttpError(400, "The rows to leave out aren't in this file. Open it again.");
  const left = new Set(leaveOut);
  const fresh = file.rows.filter((r) => !imported.has(r.hash) && !left.has(r.line));
  if (fresh.length === 0) return { expenses: 0, payments: 0 };
  const { ids, added } = readPeople(body.people, file, usedColumns(fresh), viewer);
  const parts = (list: { column: number; cents: number }[]) => list.map((p) => ({ member_id: ids.get(p.column)!, cents: p.cents }));
  const result = check(
    await db().rpc("import_splitwise", {
      p_group_id: group.id,
      p_currency: group.settings.currency,
      p_people: added,
      p_rows: fresh.map((r) => ({
        key: r.hash,
        type: r.type,
        description: r.description,
        cents: r.cents,
        category: matchCategory(r.category, categories),
        date: r.date,
        notes: r.notes,
        payers: parts(r.paid),
        splits: parts(r.shares),
      })),
      p_actor_name: member.name,
    }),
  ) as ImportResult | null;
  if (!result) throw new HttpError(409, "Someone just changed the group's currency. Open the file again.");
  return result;
}
