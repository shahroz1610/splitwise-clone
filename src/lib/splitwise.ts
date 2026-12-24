import { isDate } from "./dates";
import { parseDigits } from "./money";
import type { ExpenseKind, LeftOutRow } from "./types";

/**
 * Reads the spreadsheet Splitwise exports for a group. It has the columns Date, Description, Category, Cost and Currency, called whatever
 * they are in the language of the account, and then one for each person with what the row changed for them: what they paid minus their
 * share. An empty line, the rows, another empty line, and a row with everyone's total for each currency follow. A payment is a row in the
 * category Payment: whoever paid has plus the amount, whoever got it minus.
 */

export const MAX_IMPORT_BYTES = 2_000_000;
export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_PEOPLE = 50;
const FIXED = 5;
/** What the app takes for one amount. */
const MAX_CENTS = 1e13;

/** What a column has for one row. */
interface Part {
  /** Which person's column, from 0. */
  column: number;
  cents: number;
}

export interface ImportedRow {
  /** Where it is in the file, from 1, as a spreadsheet shows it. */
  line: number;
  date: string;
  description: string;
  /** The same in every export that has this row, whoever the people are matched to. Rows that are exactly alike are numbered. */
  key: string;
  type: ExpenseKind | "payment";
  /** As Splitwise calls it. */
  category: string;
  /** The whole description, if it's too long for one here. */
  notes: string | null;
  cents: number;
  /** For a payment, only whoever sent it and whoever got it. */
  paid: Part[];
  shares: Part[];
  /** What it changes for each person, as in the file. */
  net: Part[];
  /** Several people got money back, so who paid how much had to be assumed. */
  assumed: boolean;
}

export interface SplitwiseFile {
  people: string[];
  rows: ImportedRow[];
  /** Rows that make no difference here, or can't be here. */
  skipped: LeftOutRow[];
  /** Rows that need a look: they can't be read, or don't add up. */
  problems: LeftOutRow[];
  /** People whose total in the file isn't what the rows add up to. */
  totalsDiffer: string[];
}

export type SplitwiseResult = ({ ok: true } & SplitwiseFile) | { ok: false; error: string };

/** Split a CSV file into cells, or null if a quote isn't closed. Each row knows on which line it starts. */
export function parseCsv(text: string, delimiter: string): { line: number; cells: string[] }[] | null {
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    rows.push({ line: start, cells: [...cells, cell] });
    cells = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else {
        if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
        cell += c;
      }
    } else if (c === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (c === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
      start = ++line;
    } else cell += c;
  }
  if (quoted) return null;
  if (cell || cells.length) endRow();
  return rows;
}

/** An amount in cents, or why it isn't one. Files saved again by a spreadsheet can have either decimal convention. */
export function readAmount(text: string): number | "ambiguous" | "invalid" {
  const [, sign, spaced] = /^([+\-−]?)\s*(.*)$/.exec(text.trim()) ?? ["", "", ""];
  // "1 234,56" and "1'234.56".
  const s = /^\d{1,3}([\s'’]\d{3})+([.,]\d+)?$/.test(spaced) ? spaced.replace(/[\s'’]/g, "") : spaced;
  // One group of three could be thousands or decimals.
  if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(s)) return "ambiguous";
  const digits = parseDigits(s);
  // A third decimal would have to be rounded, and then a row might no longer add up.
  if (digits === null || !/^\d*(\.\d{0,2}0*)?$/.test(digits)) return "invalid";
  const cents = Math.round(Number(digits) * 100);
  if (cents > MAX_CENTS) return "invalid";
  return sign && sign !== "+" && cents ? -cents : cents;
}

type DateOrder = "day first" | "month first" | null;
const SHORT_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/;

/** In which order a file has day and month, if one of its dates shows it and none shows the opposite. */
function dateOrder(dates: string[]): DateOrder {
  const orders = new Set<DateOrder>();
  for (const d of dates) {
    const m = SHORT_DATE.exec(d);
    if (!m) continue;
    if (Number(m[1]) > 12) orders.add("day first");
    if (Number(m[3]) > 12) orders.add("month first");
  }
  return orders.size === 1 ? [...orders][0] : null;
}

/** A date as "2026-01-31", or why it isn't one. */
export function readDate(text: string, order: DateOrder = null): { date: string } | "ambiguous" | "invalid" {
  if (isDate(text)) return { date: text };
  const m = SHORT_DATE.exec(text);
  if (!m) return "invalid";
  const [a, b] = [m[1].padStart(2, "0"), m[3].padStart(2, "0")];
  const [dayFirst, monthFirst] = [`${m[4]}-${b}-${a}`, `${m[4]}-${a}-${b}`];
  // With dots it's always the day first.
  if (m[2] === "." || order === "day first") return isDate(dayFirst) ? { date: dayFirst } : "invalid";
  if (order === "month first") return isDate(monthFirst) ? { date: monthFirst } : "invalid";
  if (dayFirst === monthFirst) return isDate(dayFirst) ? { date: dayFirst } : "invalid";
  return isDate(dayFirst) && isDate(monthFirst) ? "ambiguous" : "invalid";
}

/** What Splitwise calls payments, in the languages it's known for. In any other one they become expenses with the same effect on balances. */
const PAYMENT = new Set(
  ["payment", "zahlung", "pago", "paiement", "pagamento", "betaling", "płatność", "betalning", "maksu", "pembayaran", "ödeme", "платеж", "платёж", "支払い", "付款", "결제"].map(
    (w) => w.normalize("NFC"),
  ),
);
const isPayment = (category: string) => PAYMENT.has(category.toLowerCase());

/** Text in one line, without anything that can't be stored or seen. */
const clean = (s: string) =>
  s
    .toWellFormed()
    .normalize("NFC")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();

/** The first characters of a text, without cutting one in half. */
function shorten(text: string, max: number) {
  let short = "";
  for (const c of text) {
    if (short.length + c.length > max - 1) break;
    short += c;
  }
  return `${short}…`;
}

/**
 * Who paid and who shares it, so that everyone's balance changes by exactly what the file says. It only has the difference between the
 * two. With one person getting money back, they paid for all of it. With several, they're assumed to have split what's left after the
 * others' shares equally between them, each paying that on top of what they get back. That's what happened if it was split equally.
 */
export function reconstruct(net: Part[], cost: number): { paid: Part[]; shares: Part[] } {
  const back = net.filter((n) => n.cents > 0);
  const rest = cost - back.reduce((sum, n) => sum + n.cents, 0);
  // The odd cents go to the first ones.
  const own = back.map((_, i) => Math.floor(rest / back.length) + (i < rest % back.length ? 1 : 0));
  return {
    paid: back.map((n, i) => ({ column: n.column, cents: n.cents + own[i] })),
    shares: [...back.map((n, i) => ({ column: n.column, cents: own[i] })), ...net.filter((n) => n.cents < 0).map((n) => ({ column: n.column, cents: -n.cents }))]
      .filter((s) => s.cents > 0)
      .sort((a, b) => a.column - b.column),
  };
}

/** Read an exported file, for a group with this currency. Anything unclear is listed as a problem, never guessed. */
export function parseSplitwise(file: string, currency: string): SplitwiseResult {
  const text = file.replace(/^\uFEFF/, "");
  const header = text.split(/\r\n|\r|\n/).find((l) => l.trim()) ?? "";
  // Excel writes semicolons where a comma is the decimal sign.
  const delimiter = [",", ";", "\t"].reduce((best, d) => (header.split(d).length > header.split(best).length ? d : best));
  const all = parseCsv(text, delimiter);
  if (!all) return { ok: false, error: "This file is damaged: a quote is opened but never closed. Export it from Splitwise again." };
  const filled = all.filter((r) => r.cells.some((c) => c.trim()));
  const names = (filled[0]?.cells ?? []).map(clean);
  // A spreadsheet can add empty columns at the end.
  while (names.length && !names.at(-1)) names.pop();
  const people = names.slice(FIXED);
  const notOne = {
    ok: false,
    error: "This doesn't look like a spreadsheet exported from Splitwise. It should have the columns Date, Description, Category, Cost, Currency, and one for each person.",
  } as const;
  // The second one is what this app exports itself.
  if (people.length === 0 || names.some((n) => !n) || names[6] === "Paid by") return notOne;
  if (people.length > MAX_IMPORT_PEOPLE) return { ok: false, error: `There can be at most ${MAX_IMPORT_PEOPLE} people in the file.` };
  const body = filled.slice(1);
  if (body.length === 0) return { ok: false, error: "There are no expenses in this file." };
  if (body.length > MAX_IMPORT_ROWS) return { ok: false, error: `There can be at most ${MAX_IMPORT_ROWS.toLocaleString("en")} rows in the file.` };
  if (!body.some((r) => /^[A-Z]{3}$/.test(clean(r.cells[4] ?? "").toUpperCase()))) return notOne;

  // Rows with neither a category nor a cost are everyone's totals, "Total balance" in any language, if nothing but those follows. Only the
  // last one for each currency: anywhere else it's a row that lost something.
  const totalsFor = new Map<string, number>();
  for (const { line, cells } of body.toReversed()) {
    const [, , category, cost, code] = cells.slice(0, FIXED).map(clean);
    if (category || cost || !/^[A-Z]{3}$/i.test(code ?? "") || totalsFor.has(code.toUpperCase())) break;
    totalsFor.set(code.toUpperCase(), line);
  }

  const order = dateOrder(body.map((r) => clean(r.cells[0])));
  const result: SplitwiseFile = { people, rows: [], skipped: [], problems: [], totalsDiffer: [] };
  const seen = new Map<string, number>();
  const sums = people.map(() => 0);
  let totals: string[] | null = null;

  for (const { line, cells: raw } of body) {
    const [dateText, description, category, costText, code] = raw.slice(0, FIXED).map(clean);
    const row = { line, date: dateText, description: description || category || "Expense", cost: costText ?? "" };
    const problem = (reason: string) => result.problems.push({ ...row, reason });
    const skip = (reason: string) => result.skipped.push({ ...row, reason });

    if (totalsFor.get(code?.toUpperCase()) === line) {
      if (code.toUpperCase() === currency) totals = raw.slice(FIXED);
      continue;
    }
    if (raw.length < names.length || raw.slice(names.length).some((c) => c.trim())) {
      problem("It doesn't have as many columns as the first row.");
      continue;
    }
    if (!/^[A-Z]{3}$/i.test(code)) {
      problem(code ? `“${code}” isn't a currency.` : "It has no currency.");
      continue;
    }
    if (code.toUpperCase() !== currency) {
      skip(`It's in ${code.toUpperCase()}, and this group is in ${currency}.`);
      continue;
    }
    const day = readDate(dateText, order);
    if (typeof day === "string") {
      problem(day === "ambiguous" ? `“${dateText}” could be two different days.` : dateText ? `“${dateText}” isn't a date that can be read for certain.` : "It has no date.");
      continue;
    }
    row.date = day.date;
    const amounts = [costText, ...raw.slice(FIXED, names.length).map((c) => c.trim())].map((t, i) => ({ t, cents: i > 0 && !t ? 0 : readAmount(t) }));
    const unclear = amounts.find((a) => typeof a.cents === "string");
    if (unclear) {
      problem(unclear.cents === "ambiguous" ? `“${unclear.t}” could be two different amounts.` : unclear.t ? `“${unclear.t}” isn't an amount.` : "It has no cost.");
      continue;
    }
    const [cost, ...nets] = amounts.map((a) => a.cents as number);
    const net = nets.map((cents, column) => ({ column, cents })).filter((n) => n.cents !== 0);
    if (net.reduce((sum, n) => sum + n.cents, 0) !== 0) {
      problem("What people get back isn't the same as what the others owe.");
      continue;
    }
    if (net.length === 0) {
      skip("Nobody owes anybody anything for it, and the file doesn't say who paid.");
      continue;
    }
    // A refund has a negative cost here: it's money back in this app, where whoever got it owes the others.
    const type = cost < 0 ? "income" : "expense";
    const amount = Math.abs(cost);
    const change = cost < 0 ? net.map((n) => ({ ...n, cents: -n.cents })) : net;
    if (change.reduce((sum, n) => sum + Math.max(n.cents, 0), 0) > amount) {
      problem("People get back more than it cost.");
      continue;
    }
    for (const n of net) sums[n.column] += n.cents;

    // One person paid all of it for one other.
    const direct = type === "expense" && net.length === 2 && Math.abs(net[0].cents) === amount;
    const payment = direct && isPayment(category);
    // Not the category, which someone may have changed since, and not how a payment is described. Both are in the language of the account,
    // which may be one whose word for payments isn't known, so this goes for everything that could be one.
    const who = net.map((n) => [people[n.column], n.cents]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : Number(a[1]) - Number(b[1])));
    const identity = JSON.stringify([row.date, direct ? null : description, cost, currency, who]);
    const number = (seen.get(identity) ?? 0) + 1;
    seen.set(identity, number);
    const long = row.description.length > 120;
    result.rows.push({
      line,
      date: row.date,
      key: `${number} ${identity}`,
      type: payment ? "payment" : type,
      category,
      description: long ? shorten(row.description, 120) : row.description,
      notes: long ? row.description : null,
      cents: amount,
      ...reconstruct(change, amount),
      net,
      assumed: change.filter((n) => n.cents > 0).length > 1,
    });
  }
  // Without the rows that have a problem they can't be the same.
  if (totals && result.problems.length === 0) result.totalsDiffer = people.filter((_, i) => readAmount(totals[i]?.trim() || "0") !== sums[i]);
  return { ok: true, ...result };
}

/** Where Splitwise's own categories go. Their names are only known in English. */
const CATEGORIES: Record<string, string[]> = {
  food: ["dining out", "liquor", "food and drink - other", "food and drink"],
  groceries: ["groceries"],
  rent: ["rent", "mortgage"],
  utilities: ["cleaning", "electricity", "heat/gas", "trash", "tv/phone/internet", "water", "utilities - other", "utilities"],
  transport: ["bicycle", "bus/train", "car", "gas/fuel", "parking", "taxi", "transportation - other", "transportation"],
  travel: ["hotel", "plane"],
  entertainment: ["games", "movies", "music", "sports", "entertainment - other", "entertainment"],
  shopping: ["clothing", "electronics", "furniture", "household supplies"],
  health: ["medical expenses"],
  gifts: ["gifts"],
};
const KNOWN = new Map(Object.entries(CATEGORIES).flatMap(([id, names]) => names.map((name) => [name, id])));

/** The group's category for one from Splitwise: one with the same name, the obvious one, or General. */
export function matchCategory(name: string, categories: { id: string; label: string }[]): string {
  const same = categories.find((c) => c.label.toLowerCase() === name.toLowerCase());
  const known = KNOWN.get(name.toLowerCase());
  return same?.id ?? categories.find((c) => c.id === known)?.id ?? "general";
}

/** Who a column probably is: someone with the same name, or the only one with the same first name. */
export function suggestPerson<T extends { name: string }>(column: string, members: T[]): T | null {
  const fold = (s: string) =>
    clean(s)
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{Mn}/gu, "");
  const first = (s: string) => fold(s).split(" ")[0];
  const same = members.filter((m) => fold(m.name) === fold(column));
  if (same.length) return same.length === 1 ? same[0] : null;
  const alike = members.filter((m) => first(m.name) === first(column) && (!fold(m.name).includes(" ") || !fold(column).includes(" ")));
  return alike.length === 1 ? alike[0] : null;
}
