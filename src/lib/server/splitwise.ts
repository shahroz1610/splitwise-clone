import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { pickColor } from "../categories";
import { type ImportedRow, MAX_IMPORT_BYTES, matchCategory, parseSplitwise, type SplitwiseFile, suggestPerson } from "../splitwise";
import type { ImportPreview, ImportResult } from "../types";
import type { Viewer } from "./auth";
import { check } from "./check";
import { HttpError, str } from "./http";
import { isUuid } from "./rows";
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

/** The rows a group has already, by key, and whether what they became is deleted. */
async function loadImported(groupId: string) {
  return new Map(Object.entries(check(await db().rpc("imported_rows", { p_group_id: groupId })) as Record<string, boolean>));
}

/** Which columns the new rows are about. The others don't have to be matched to anyone. */
const usedColumns = (rows: ImportedRow[]) => new Set(rows.flatMap((r) => [...r.paid, ...r.shares].map((p) => p.column)));

/** Say what importing a file would do, without changing anything. */
export async function previewImport(body: Record<string, unknown>, { group }: Viewer): Promise<ImportPreview> {
  const file = readFile(body.csv, group.settings.currency);
  const [imported, { expenses, payments }, categories] = await Promise.all([loadImported(group.id), loadLedger(group.id), loadCategories(group.id)]);
  const fresh = file.rows.filter((r) => !imported.has(r.hash));
  const used = usedColumns(fresh);

  // Someone may have typed some of them in, or renamed a person in Splitwise, which makes it another row.
  const there = new Set([
    ...expenses.map((e) => JSON.stringify([e.kind, e.expense_date, e.amount_cents, e.description.toLowerCase()])),
    ...payments.map((p) => JSON.stringify(["payment", p.payment_date, p.amount_cents])),
  ]);
  const similar = (r: ImportedRow) => there.has(JSON.stringify([r.type, r.date, r.cents, ...(r.type === "payment" ? [] : [r.description.toLowerCase()])]));

  const active = [...group.members.values()].filter((m) => !m.archived);
  const suggested = file.people.map((name) => suggestPerson(name, active)?.id ?? null);
  const change = file.people.map(() => 0);
  for (const r of fresh) for (const n of r.net) change[n.column] += n.cents;
  return {
    people: file.people.map((name, i) => ({
      name,
      used: used.has(i),
      change_cents: change[i],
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
      similar: similar(r),
    })),
    already: file.rows.length - fresh.length,
    already_deleted: file.rows.filter((r) => imported.get(r.hash)).length,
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
      if (member.archived) throw new HttpError(400, `${member.name} is no longer in the group. Restore them in People first.`);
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
  const fresh = file.rows.filter((r) => !imported.has(r.hash));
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
