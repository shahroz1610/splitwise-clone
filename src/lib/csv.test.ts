import { expect, test } from "bun:test";
import { csvDisposition, ledgerCsv } from "./csv";
import type { Expense, Member, Payment } from "./types";

const member = (id: string, name: string, archived = false): Member => ({ id, name, archived, color: "", created_at: "", email: null, avatar_url: null, linked: false });
const expense = (e: Partial<Expense>): Expense => ({
  id: "e",
  kind: "expense",
  description: "Dinner",
  amount_cents: 1000,
  payers: [{ member_id: "a", paid_cents: 1000 }],
  category: "food",
  split_type: "exact",
  expense_date: "2026-01-01",
  notes: null,
  created_at: "2026-01-01T10:00:00Z",
  updated_at: "",
  schedule_id: null,
  splits: [{ member_id: "a", share_cents: 1000, input_value: null }],
  ...e,
});
const payment = (p: Partial<Payment>): Payment => ({
  id: "p",
  from_member: "a",
  to_member: "b",
  amount_cents: 500,
  payment_date: "2026-01-01",
  note: null,
  created_at: "2026-01-01T11:00:00Z",
  updated_at: "2026-01-01T11:00:00Z",
  parts: [],
  deleted_parts: [],
  ...p,
});
const settings = { group_name: "Flat", currency: "EUR", simplify_debts: true };
const categories = [{ id: "food", label: "Food & drink", icon: "", color: "" }];
const anna = member("a", "Anna");
const ben = member("b", "Ben");
const csv = (members: Member[], expenses: Expense[], payments: Payment[] = []) => ledgerCsv({ settings, members, categories, expenses, payments });
const lines = (text: string) => text.replace(/^\uFEFF/, "").split("\r\n");

test("one row per expense and payment, oldest first, with everyone's share", () => {
  const split = [
    { member_id: "a", share_cents: 5, input_value: null },
    { member_id: "b", share_cents: 123456784, input_value: null },
  ];
  const text = csv(
    [anna, ben],
    [
      expense({ id: "2", expense_date: "2026-02-01", description: "Later" }),
      expense({ id: "1", amount_cents: 123456789, splits: split, notes: "Big one" }),
      expense({ id: "3", created_at: "2026-01-01T12:00:00Z", description: "Same day, after the payment" }),
    ],
    [payment({ note: "Cash" })],
  );
  expect(text).toBe(
    [
      "\uFEFFDate,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna,Ben,Notes",
      "2026-01-01,Expense,Dinner,Food & drink,EUR,1234567.89,Anna,,0.05,1234567.84,Big one",
      "2026-01-01,Payment,,,EUR,5.00,Anna,Ben,,,Cash",
      '2026-01-01,Expense,"Same day, after the payment",Food & drink,EUR,10.00,Anna,,10.00,,',
      "2026-02-01,Expense,Later,Food & drink,EUR,10.00,Anna,,10.00,,",
      "",
    ].join("\r\n"),
  );
});

test("several payers are named with what each paid, and can't run as a formula either", () => {
  const payers = [
    { member_id: "a", paid_cents: 700 },
    { member_id: "b", paid_cents: 300 },
  ];
  const paidBy = (one: string, other: string) => lines(csv([member("a", one), member("b", other)], [expense({ payers })]))[1].split("EUR,10.00,")[1];
  expect(paidBy("Anna", "Ben")).toBe("Anna 7.00 + Ben 3.00,,10.00,,");
  expect(paidBy("=A1", "@B1")).toBe("'=A1 7.00 + '@B1 3.00,,10.00,,");
  expect(paidBy("Lee, Anna", "B;=1")).toBe(`"Lee, Anna 7.00 + B;'=1 3.00",,10.00,,`);
  // Someone who only paid has a column too.
  expect(lines(csv([anna, member("b", "Gone", true)], [expense({ payers })]))[0]).toContain(",Anna,Gone,");
});

test("a payment says what it was for, in a column that was empty before", () => {
  const dinner = expense({ id: "1" });
  const taxi = expense({ id: "2", description: "=Taxi; -1", expense_date: "2026-01-02" });
  const parts = [
    { expense_id: "1", amount_cents: 300 },
    { expense_id: "2", amount_cents: 150 },
  ];
  const [heading, , row] = lines(csv([anna, ben], [dinner, taxi], [payment({ parts })]));
  expect(heading).toBe("Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna,Ben,Notes");
  expect(row).toBe("2026-01-01,Payment,For Dinner 3.00 + =Taxi; '-1 1.50,,EUR,5.00,Anna,Ben,,,");
  // Loaded a moment apart, so one of them isn't there.
  expect(lines(csv([anna, ben], [dinner], [payment({ parts })]))[2]).toBe("2026-01-01,Payment,For Dinner 3.00,,EUR,5.00,Anna,Ben,,,");
  expect(lines(csv([anna, ben], [], [payment({ parts })]))[1]).toBe("2026-01-01,Payment,,,EUR,5.00,Anna,Ben,,,");
  expect(lines(csv([anna, ben], [dinner], [payment({ deleted_parts: [{ description: "Gone", amount_cents: 1 }] })]))[2]).toBe("2026-01-01,Payment,,,EUR,5.00,Anna,Ben,,,");
});

test("what was paid in another currency has columns at the end, which are only there if it's needed", () => {
  const original = { currency: "KWD", amount: 12_345, rate: "298.01", rate_date: "2026-01-01" };
  const [heading, plain, foreign, paid] = lines(
    csv([anna, member("b", "Exchange rate")], [expense({}), expense({ id: "f", expense_date: "2026-01-02", notes: "Hi", original })], [payment({ payment_date: "2026-01-03" })]),
  );
  expect(heading).toBe("Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna,Exchange rate (2),Notes,Original currency,Original amount,Exchange rate");
  expect(plain).toBe("2026-01-01,Expense,Dinner,Food & drink,EUR,10.00,Anna,,10.00,,,,,");
  expect(foreign).toBe("2026-01-02,Expense,Dinner,Food & drink,EUR,10.00,Anna,,10.00,,Hi,KWD,12.345,298.01");
  expect(paid).toBe("2026-01-03,Payment,,,EUR,5.00,Anna,Exchange rate (2),,,,,,");
});

test("someone called like one of those columns keeps that name while they aren't there", () => {
  const people = ["Original currency", "original amount", "Exchange rate"].map((name, i) => member(`x${i}`, name));
  expect(lines(csv(people, [expense({ splits: [], payers: [{ member_id: "x0", paid_cents: 1000 }] })])).slice(0, 2)).toEqual([
    "Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Original currency,original amount,Exchange rate,Notes",
    "2026-01-01,Expense,Dinner,Food & drink,EUR,10.00,Original currency,,,,,",
  ]);
});

test("money back is called Income, with its amounts as they are", () => {
  const [, row] = lines(csv([anna, ben], [expense({ kind: "income", description: "Deposit" })]));
  expect(row).toBe("2026-01-01,Income,Deposit,Food & drink,EUR,10.00,Anna,,10.00,,");
});

test("commas, quotes and line breaks are quoted", () => {
  const [, row] = lines(csv([anna], [expense({ description: 'The "big", red one', notes: "one\ntwo" })]));
  expect(row).toBe('2026-01-01,Expense,"The ""big"", red one",Food & drink,EUR,10.00,Anna,,10.00,"one\ntwo"');
});

test("typed text can't run as a formula, and our own numbers are left alone", () => {
  for (const start of ["=", "+", "-", "@", "\t", "\r"]) {
    const typed = `${start}HYPERLINK(1)`;
    const text = csv([member("a", typed)], [expense({ description: typed, notes: typed })], [payment({ to_member: "a", note: typed })]);
    // Heading, description, notes, payer, both sides of the payment and its note: each with the quote in front of it.
    expect(text.split(typed).length - 1).toBe(7);
    expect(text.split(`'${typed}`).length - 1).toBe(7);
  }
  expect(lines(csv([anna], [expense({ description: "2-1=1" })]))[1]).toContain(",2-1=1,");
});

// Where Excel splits on semicolons it doesn't see our quotes either, so any of these can start a cell of its own.
test("nor can text after a semicolon, tab or line break inside it", () => {
  for (const [typed, safe] of [
    ["Lunch;=1+1", "Lunch;'=1+1"],
    ["hi\n=1+1", "hi\n'=1+1"],
    ["hi\r\n+1", "hi\r\n'+1"],
    ["a\t-1", "a\t'-1"],
    ["a; \u00a0@x", "a; \u00a0'@x"],
    ['a;"=1+1"', `a;"'=1+1"`],
    ['a; " =1', `a; " '=1`],
    ["=1;=2;;=3", "'=1;'=2;;'=3"],
    ["a;b=1; c-d\ne+f", "a;b=1; c-d\ne+f"],
  ]) {
    const row = csv([anna], [expense({ description: "x", notes: typed })]).slice(0, -2);
    const cell = /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
    expect(row, typed).toEndWith(`,10.00,${cell}`);
  }
});

test("former members are there if they're in the data", () => {
  const people = [anna, member("b", "Payer", true), member("c", "Sharer", true), member("d", "Sender", true), member("e", "Bystander", true)];
  const shares = [{ member_id: "c", share_cents: 1000, input_value: null }];
  const [header] = lines(csv(people, [expense({ payers: [{ member_id: "b", paid_cents: 1000 }], splits: shares })], [payment({ from_member: "d", to_member: "a" })]));
  expect(header).toBe("Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna,Payer,Sharer,Sender,Notes");
});

test("people who share a name, or have a column's name, can be told apart", () => {
  const people = [ben, member("c", "ben"), member("d", "Ben (2)"), member("e", "Notes")];
  const [header, row] = lines(csv(people, [expense({ payers: [{ member_id: "c", paid_cents: 1000 }], splits: [{ member_id: "c", share_cents: 1000, input_value: null }] })]));
  expect(header).toEndWith("Paid to,Ben,ben (2),Ben (2) (2),Notes (2),Notes");
  expect(row).toEndWith("10.00,ben (2),,,10.00,,,");
});

test("file names are safe in the header, and keep other alphabets", () => {
  expect(csvDisposition("Flat 12")).toBe(`attachment; filename="Flat 12.csv"; filename*=UTF-8''Flat%2012.csv`);
  expect(csvDisposition("Café (été)")).toBe(`attachment; filename="Caf_ (_t_).csv"; filename*=UTF-8''Caf%C3%A9%20%28%C3%A9t%C3%A9%29.csv`);
  expect(csvDisposition("गोवा 🏖")).toContain(encodeURIComponent("गोवा 🏖"));
  expect(csvDisposition('a"; x="\r\nSet-Cookie: b=1/../c\\100%')).toBe(
    `attachment; filename="a-; x=---Set-Cookie- b=1-..-c-100_.csv"; filename*=UTF-8''a-%3B%20x%3D---Set-Cookie-%20b%3D1-..-c-100%25.csv`,
  );
  expect(csvDisposition("..\u202Egpj")).toContain(`filename="gpj.csv"`);
  expect(csvDisposition("...")).toContain(`filename="group.csv"`);
  for (const name of ["Ünïcödé", "日本", "\ud83d", "a\nb"]) expect(csvDisposition(name)).toMatch(/^[ -~]+$/);
});
