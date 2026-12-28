import { amountToInput } from "./currency";
import { centsToInput } from "./money";
import type { Expense, GroupState, Member, Payment } from "./types";

const BEFORE = ["Date", "Type", "Description", "Category", "Currency", "Amount", "Paid by", "Paid to"];
const AFTER = ["Notes"];
/** Only there if something was paid in another currency. At the end, so that the other columns stay where they are. */
const PAID_IN = ["Original currency", "Original amount", "Exchange rate"];

/**
 * Text someone typed. Spreadsheets run a cell that starts with = + - or @ as a formula; a ' in front makes it plain text. Where
 * Excel splits on semicolons it doesn't see the quotes around a value either, so a cell can start in the middle of one too.
 */
function text(value: string) {
  const safe = value.replace(/(^|[;\t\r\n])([\s"]*)(?=[=+\-@])/g, "$1$2'");
  return /^[\t\r\n]/.test(safe) ? `'${safe}` : safe;
}

function line(cells: string[]) {
  return `${cells.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")}\r\n`;
}

/** A name for each person that no other column has, so two people called Ben are "Ben" and "Ben (2)". */
function columnNames(members: Member[], others: string[]): Map<string, string> {
  const taken = new Set(others.map((h) => h.toLowerCase()));
  const names = new Map<string, string>();
  for (const { id, name } of members) {
    let unique = name;
    for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name} (${n})`;
    taken.add(unique.toLowerCase());
    names.set(id, text(unique));
  }
  return names;
}

/** Every expense and payment of a group, oldest first, with a column for each person's share. */
export function ledgerCsv({ settings, members, categories, expenses, payments }: Pick<GroupState, "settings" | "members" | "categories" | "expenses" | "payments">): string {
  const involved = new Set([...expenses.flatMap((e) => [...e.payers, ...e.splits].map((x) => x.member_id)), ...payments.flatMap((p) => [p.from_member, p.to_member])]);
  const people = members.filter((m) => !m.archived || involved.has(m.id));
  const foreign = expenses.some((e) => e.original);
  const after = foreign ? [...AFTER, ...PAID_IN] : AFTER;
  const names = columnNames(people, [...BEFORE, ...after]);
  const name = (id: string) => names.get(id) ?? "";

  // With several payers, also what each one paid: "Anna 30.00 + Ben 20.00".
  const paidBy = ({ payers }: Expense) => (payers.length === 1 ? name(payers[0].member_id) : payers.map((p) => `${name(p.member_id)} ${centsToInput(p.paid_cents)}`).join(" + "));

  const none = PAID_IN.map(() => "");
  const labels = new Map(categories.map((c) => [c.id, text(c.label)]));

  const expenseCells = (e: Expense) => {
    const shares = new Map(e.splits.map((s) => [s.member_id, centsToInput(s.share_cents)]));
    return [
      ...[
        e.expense_date,
        e.kind === "income" ? "Income" : "Expense",
        text(e.description),
        labels.get(e.category) ?? "",
        settings.currency,
        centsToInput(e.amount_cents),
        paidBy(e),
        "",
      ],
      ...people.map((m) => shares.get(m.id) ?? ""),
      text(e.notes ?? ""),
      ...(foreign ? (e.original ? [e.original.currency, amountToInput(e.original.amount, e.original.currency), e.original.rate] : none) : []),
    ];
  };
  // Which expenses it was for and how much each: "For Dinner 25.00 + Taxi 9.50".
  const described = new Map(expenses.map((e) => [e.id, e.description]));
  const paidFor = ({ parts }: Payment) => {
    const listed = parts.filter((x) => described.has(x.expense_id)).map((x) => `${described.get(x.expense_id)} ${centsToInput(x.amount_cents)}`);
    return listed.length ? text(`For ${listed.join(" + ")}`) : "";
  };
  const paymentCells = (p: Payment) => [
    ...[p.payment_date, "Payment", paidFor(p), "", settings.currency, centsToInput(p.amount_cents), name(p.from_member), name(p.to_member)],
    ...people.map(() => ""),
    text(p.note ?? ""),
    ...(foreign ? none : []),
  ];

  const rows = [
    ...expenses.map((e) => ({ key: [e.expense_date, e.created_at, e.id], cells: expenseCells(e) })),
    ...payments.map((p) => ({ key: [p.payment_date, p.created_at, p.id], cells: paymentCells(p) })),
  ].sort((a, b) => {
    const i = a.key.findIndex((k, at) => k !== b.key[at]);
    return i < 0 ? 0 : a.key[i] < b.key[i] ? -1 : 1;
  });

  // Excel only reads a file as UTF-8 if it starts with a byte order mark.
  return `\uFEFF${[[...BEFORE, ...people.map((m) => name(m.id)), ...after], ...rows.map((r) => r.cells)].map(line).join("")}`;
}

/** Content-Disposition for downloading `name`.csv, whatever characters are in it. */
export function csvDisposition(name: string): string {
  // Not allowed in file names, or able to disguise one by changing the direction it's read in.
  const safe = name
    .toWellFormed()
    .replace(/[\p{Cc}\\/:*?"<>|]/gu, "-")
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/^[.\s]+/, "");
  const file = `${safe || "group"}.csv`;
  // The plain one is for clients that don't know filename*. Some of them decode %xx, so there's none in it.
  const ascii = file.replace(/[^ -~]|%/gu, "_");
  const encoded = encodeURIComponent(file).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
