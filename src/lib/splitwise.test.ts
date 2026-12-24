import { describe, expect, test } from "bun:test";
import { matchCategory, parseCsv, parseSplitwise, readAmount, readDate, reconstruct, suggestPerson } from "./splitwise";

const HEAD = "Date,Description,Category,Cost,Currency,Anna,Ben,Cleo";
const file = (...rows: string[]) => `${HEAD}\n\n${rows.join("\n")}\n`;
function parse(text: string, currency = "EUR") {
  const result = parseSplitwise(text, currency);
  if (!result.ok) throw new Error(result.error);
  return result;
}
const one = (row: string) => {
  const { rows, problems, skipped } = parse(file(row));
  return { row: rows[0], reason: [...problems, ...skipped][0]?.reason };
};
const error = (text: string) => {
  const result = parseSplitwise(text, "EUR");
  return result.ok ? null : result.error;
};
const ANNA = 0;
const BEN = 1;
const CLEO = 2;

describe("the file as Splitwise makes it", () => {
  const EXPORT = file(
    '2026-07-04,"Dinner, with ""wine""",Dining out,30.00,EUR,20.00,-10.00,-10.00',
    "2026-07-05,Ben paid Anna,Payment,10.00,EUR,-10.00,10.00,0.00",
    "2026-07-06,Hotel,Hotel,1200.00,EUR,-400.00,800.00,-400.00",
    "",
    "2026-08-02,Total balance, , ,EUR,-390.00,800.00,-410.00",
  );

  test("expenses, payments and the total at the end", () => {
    const { people, rows, skipped, problems, totalsDiffer } = parse(EXPORT);
    expect([people, skipped, problems, totalsDiffer]).toEqual([["Anna", "Ben", "Cleo"], [], [], []]);
    expect(rows).toMatchObject([
      { line: 3, type: "expense", date: "2026-07-04", description: 'Dinner, with "wine"', category: "Dining out", cents: 3000, assumed: false },
      { line: 4, type: "payment", cents: 1000, paid: [{ column: BEN, cents: 1000 }], shares: [{ column: ANNA, cents: 1000 }] },
      { line: 5, type: "expense", cents: 120000, paid: [{ column: BEN, cents: 120000 }] },
    ]);
    expect(rows[0].paid).toEqual([{ column: ANNA, cents: 3000 }]);
    expect(rows[0].shares).toEqual([ANNA, BEN, CLEO].map((column) => ({ column, cents: 1000 })));
  });

  test("the same file saved by a spreadsheet gives the same rows, with the same keys", () => {
    const keys = parse(EXPORT).rows.map((r) => r.key);
    const crlf = `\uFEFF${EXPORT.replaceAll("\n", "\r\n")}`;
    const german = `\uFEFF${[
      "Datum;Beschreibung;Kategorie;Kosten;Währung;Anna;Ben;Cleo;;",
      ";;;;;;;;;",
      '04.07.2026;"Dinner, with ""wine""";Restaurant;30,00;EUR;20,00;-10,00;-10,00;;',
      "05.07.2026;Ben zahlte Anna;Zahlung;10;EUR;-10;10;0;;",
      "06.07.2026;Hotel;Hotel;1.200,00;EUR;-400,00;800,00;-400,00;;",
      "02.08.2026;Gesamtbilanz; ; ;EUR;-390,00;800,00;-410,00;;",
    ].join("\r\n")}`;
    const tabs = EXPORT.replaceAll(",", "\t").replace("Dinner\t with", "Dinner, with");
    for (const text of [crlf, german, tabs, EXPORT.replaceAll("\n", "\r")]) expect(parse(text).rows.map((r) => r.key)).toEqual(keys);
  });

  test("it says so if the totals don't fit the rows", () => {
    expect(parse(EXPORT.replace("-410.00", "-409.00")).totalsDiffer).toEqual(["Cleo"]);
    expect(parse(EXPORT.replace(/\n2026-07-06.*/, "")).totalsDiffer).toEqual(["Anna", "Ben", "Cleo"]);
  });

  test("only what comes after everything else is a total", () => {
    const row = "2026-07-05,Lost something,,,EUR,5.00,-5.00,0.00";
    const reasons = (text: string) => parse(text).problems.map((p) => [p.description, p.reason]);
    const problem = ["Lost something", "It has no cost."];
    expect(reasons(EXPORT.replace("\n2026-07-06", `\n${row}\n2026-07-06`))).toEqual([problem]);
    // Also right before the totals: there's one for each currency.
    const other = "2026-08-02,Total balance, , ,USD,0.00,0.00,0.00";
    expect(reasons(EXPORT.replace("\n2026-08-02", `\n${row}\n${other}\n2026-08-02`))).toEqual([problem]);
    expect(parse(`${EXPORT.trimEnd()}\n${other}\n`)).toEqual(parse(EXPORT));
  });

  test("other files are refused", () => {
    const like = "This doesn't look like a spreadsheet exported from Splitwise.";
    for (const text of ["", "\n\n", "hello", "a,b,c\n1,2,3", "%PDF-1.7", "Date,Description,Category,Cost,Currency\n2026-01-01,a,b,1,EUR", "a,b,c,d,e,f\n1,2,3,4,5,6"])
      expect(error(text), text).toStartWith(like);
    expect(error("Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna\n2026-01-01,Expense,a,b,EUR,1.00,Anna,,1.00")).toStartWith(like);
    expect(error(HEAD)).toBe("There are no expenses in this file.");
    expect(error(file('2026-07-04,"Dinner,Dining out,30.00,EUR,20.00,-10.00,-10.00'))).toContain("a quote is opened but never closed");
    expect(error(file(...Array(5001).fill("2026-07-04,x,General,2.00,EUR,1.00,-1.00,0.00")))).toContain("at most 5,000 rows");
    expect(error(`${HEAD}${",x".repeat(50)}\n`)).toContain("at most 50 people");
  });
});

test("quotes, line breaks in a cell, and the line each row starts on", () => {
  expect(parseCsv('a,"b\nc","d""e"\r\n"",f"g,\n\nlast', ",")).toEqual([
    { line: 1, cells: ["a", "b\nc", 'd"e'] },
    { line: 3, cells: ["", 'f"g', ""] },
    { line: 4, cells: [""] },
    { line: 5, cells: ["last"] },
  ]);
});

describe("amounts and dates are never guessed", () => {
  test.each([
    ["12.50", 1250],
    ["-12.50", -1250],
    ["−12,5", -1250],
    ["0.00", 0],
    ["-0.00", 0],
    ["1500", 150000],
    ["+3", 300],
    ["1,234.56", 123456],
    ["1.234,56", 123456],
    ["1 234,56", 123456],
    ["1\u00a0234.56", 123456],
    ["1'234.50", 123450],
    ["1,00,000.00", 10000000],
    ["1,234,567", 123456700],
    ["12.500", "ambiguous"],
    ["1,234", "ambiguous"],
    ["12.345", "ambiguous"],
    ["0.505", "invalid"],
    ["12.3456", "invalid"],
    ["", "invalid"],
    ["abc", "invalid"],
    ["1e5", "invalid"],
    ["Infinity", "invalid"],
    ["1.2.3", "invalid"],
    ["12,34,5", "invalid"],
    ["€12.00", "invalid"],
    ["--5", "invalid"],
    ["99999999999999999", "invalid"],
    ["(5.00)", "invalid"],
  ] as [string, number | string][])("%p is %p", (text, expected) => {
    expect(readAmount(text)).toBe(expected as number);
  });

  test("dates", () => {
    expect(readDate("2026-02-28")).toEqual({ date: "2026-02-28" });
    expect(readDate("4.7.2026")).toEqual({ date: "2026-07-04" });
    expect(readDate("25/12/2026")).toBe("invalid");
    expect(readDate("25/12/2026", "day first")).toEqual({ date: "2026-12-25" });
    expect(readDate("3/3/2026")).toEqual({ date: "2026-03-03" });
    expect(readDate("4/7/2026")).toBe("ambiguous");
    expect(readDate("4/7/2026", "month first")).toEqual({ date: "2026-04-07" });
    for (const bad of ["2026-02-30", "4/7/26", "31.02.2026", "July 4, 2026", "20260704", "", "13/13/2026"]) expect(readDate(bad), bad).toBe("invalid");
  });

  test("a file shows its order of day and month if one of its dates does, unless another contradicts it", () => {
    const row = (date: string) => `${date},x,General,2.00,EUR,1.00,-1.00,0.00`;
    expect(parse(file(row("4/7/2026"), row("25/7/2026"))).rows.map((r) => r.date)).toEqual(["2026-07-04", "2026-07-25"]);
    expect(parse(file(row("4/7/2026"), row("7/25/2026"))).rows.map((r) => r.date)).toEqual(["2026-04-07", "2026-07-25"]);
    expect(parse(file(row("4/7/2026"), row("5/7/2026"))).problems.map((p) => p.reason)).toEqual([
      "“4/7/2026” could be two different days.",
      "“5/7/2026” could be two different days.",
    ]);
    expect(parse(file(row("4/7/2026"), row("25/7/2026"), row("7/25/2026"))).problems).toHaveLength(3);
  });

  test.each([
    ["2026-07-04,x,General,12.500,EUR,1.00,-1.00,0.00", "“12.500” could be two different amounts."],
    ["2026-07-04,x,General,abc,EUR,1.00,-1.00,0.00", "“abc” isn't an amount."],
    ["2026-07-04,x,General,,EUR,1.00,-1.00,0.00", "It has no cost."],
    ["2026-07-04,x,General,3.00,EUR,1.00,-1.01,0.00", "What people get back isn't the same as what the others owe."],
    ["2026-07-04,x,General,3.00,EUR,4.00,-4.00,0.00", "People get back more than it cost."],
    ["2026-07-04,x,General,0.00,EUR,4.00,-4.00,0.00", "People get back more than it cost."],
    ["2026-07-04,x,General,3.00,EUR,1.00,-1.00", "It doesn't have as many columns as the first row."],
    ["2026-07-04,x,General,3.00,EUR,1.00,-1.00,0.00,5.00", "It doesn't have as many columns as the first row."],
    ["2026-07-04,x,General,3.00,€,1.00,-1.00,0.00", "“€” isn't a currency."],
    [",x,General,3.00,EUR,1.00,-1.00,0.00", "It has no date."],
    ["2026-07-04,x,General,3.00,USD,1.00,-1.00,0.00", "It's in USD, and this group is in EUR."],
    ["2026-07-04,x,General,3.00,EUR,0.00,0.00,0.00", "Nobody owes anybody anything for it, and the file doesn't say who paid."],
  ])("%s", (row, reason) => {
    // Next to a good one, which has nothing to do with it.
    const { rows, problems, skipped } = parse(file("2026-07-01,ok,General,2.00,EUR,1.00,-1.00,0.00", row));
    expect([rows.length, [...problems, ...skipped].map((p) => [p.line, p.reason])]).toEqual([1, [[4, reason]]]);
  });
});

describe("who paid and who shares it", () => {
  test("several people who get money back split the rest equally, which is right if it was split equally", () => {
    // 90 for three: Anna paid 50, Ben 40.
    const { row } = one("2026-07-04,Dinner,Dining out,90.00,EUR,20.00,10.00,-30.00");
    expect(row).toMatchObject({
      assumed: true,
      paid: [
        { column: ANNA, cents: 5000 },
        { column: BEN, cents: 4000 },
      ],
    });
    expect(row.shares).toEqual([ANNA, BEN, CLEO].map((column) => ({ column, cents: 3000 })));
  });

  test("a refund, with a negative cost, is money back", () => {
    const { row } = one("2026-07-04,Deposit,General,-30.00,EUR,-20.00,10.00,10.00");
    expect(row).toMatchObject({ type: "income", cents: 3000, paid: [{ column: ANNA, cents: 3000 }], assumed: false });
    expect(row.shares).toHaveLength(3);
  });

  test("a payment between more than two people is kept as an expense, with the right balances", () => {
    expect(one("2026-07-04,x,Payment,30.00,EUR,30.00,-10.00,-20.00").row).toMatchObject({ type: "expense", paid: [{ column: ANNA, cents: 3000 }] });
  });

  test("balances change by exactly what the file says, whatever the numbers", () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let i = 0; i < 3000; i++) {
      const cents = Array.from({ length: 2 + random(6) }, () => random(20001) - 10000);
      cents.push(-cents.reduce((a, b) => a + b, 0));
      const net = cents.map((c, column) => ({ column, cents: c })).filter((n) => n.cents !== 0);
      if (!net.length) continue;
      const cost = net.reduce((sum, n) => sum + Math.max(n.cents, 0), 0) + random(3) * random(5000);
      const { paid, shares } = reconstruct(net, cost);
      const sum = (list: { cents: number }[]) => list.reduce((total, p) => total + p.cents, 0);
      expect([sum(paid), sum(shares)]).toEqual([cost, cost]);
      expect([...paid, ...shares].every((p) => p.cents > 0 && Number.isInteger(p.cents))).toBe(true);
      const change = cents.map(() => 0);
      for (const p of paid) change[p.column] += p.cents;
      for (const s of shares) change[s.column] -= s.cents;
      expect(change).toEqual(cents.map((c) => c || 0));
    }
  });
});

describe("the key of a row", () => {
  const DINNER = "2026-07-04,Dinner,Dining out,30.00,EUR,20.00,-10.00,-10.00";
  const keys = (text: string) => parse(text).rows.map((r) => r.key);

  test("two that are exactly alike have their own, also in a longer export", () => {
    const short = keys(file(DINNER, DINNER));
    expect(new Set(short).size).toBe(2);
    const long = keys(file("2026-07-01,Taxi,Taxi,9.00,EUR,6.00,-3.00,-3.00", DINNER, "2026-07-04,Dinner,Dining out,31.00,EUR,20.00,-10.00,-10.00", DINNER, DINNER));
    expect(long).toEqual(expect.arrayContaining(short));
    expect(new Set(long).size).toBe(5);
  });

  test("stays the same with more people, in another order, with another category, and in another language", () => {
    const more = `Datum,Beschreibung,Kategorie,Kosten,Währung,Dan,Cleo,Ben,Anna\n\n2026-07-04,Dinner,Restaurant,30.00,EUR,0.00,-10.00,-10.00,20.00\n2026-07-05,Ben zahlte Anna,Zahlung,5.00,EUR,0.00,0.00,5.00,-5.00\n`;
    expect(keys(more)).toEqual(keys(file(DINNER, "2026-07-05,Ben paid Anna,Payment,5.00,EUR,-5.00,5.00,0.00")));
  });

  test("is another one if anything that matters differs", () => {
    const all = [
      DINNER,
      DINNER.replace("04", "05"),
      DINNER.replace("Dinner", "Lunch"),
      DINNER.replace("30.00", "31.00"),
      DINNER.replace("20.00,-10.00,-10.00", "-10.00,20.00,-10.00"),
    ];
    expect(new Set(all.map((row) => keys(file(row))[0])).size).toBe(5);
  });

  test("of a payment is the same in a language that isn't known", () => {
    const paid = "2026-07-05,Ben paid Anna,Payment,5.00,EUR,-5.00,5.00,0.00";
    const [known, unknown] = [paid, paid.replace("Ben paid Anna,Payment", "Ben fizetett,Kifizetés")].map((row) => parse(file(row)).rows[0]);
    expect([known.type, unknown.type]).toEqual(["payment", "expense"]);
    expect(unknown.key).toBe(known.key);
    // Two on one day still count both.
    expect(new Set(keys(file(paid, paid.replace("Ben paid Anna,Payment", "Taxi,Taxi")))).size).toBe(2);
  });
});

test("descriptions that are empty, too long, or have characters that can't be stored", () => {
  expect(one("2026-07-04,,Taxi,2.00,EUR,1.00,-1.00,0.00").row.description).toBe("Taxi");
  const long = `${"😀".repeat(80)} end`;
  const { row } = one(`2026-07-04,${long},Taxi,2.00,EUR,1.00,-1.00,0.00`);
  expect(row.notes).toBe(long);
  expect(row.description.length).toBeLessThanOrEqual(120);
  expect(row.description.isWellFormed()).toBe(true);
  expect(one(`2026-07-04,"a\u0000\tb\n c\ud800",Taxi,2.00,EUR,1.00,-1.00,0.00`).row.description).toBe("a b c\ufffd");
});

test("categories go where it's obvious, and otherwise to General", () => {
  const categories = ["general", "food", "transport", "utilities"].map((id) => ({ id, label: id }));
  const match = (name: string) => matchCategory(name, [...categories, { id: "c1", label: "Pets" }]);
  expect(["Dining out", "Heat/gas", "gas/fuel", "pets", "Hotel", "Insurance", ""].map(match)).toEqual(["food", "utilities", "transport", "c1", "general", "general", "general"]);
});

test("people are suggested by name, but not if there's doubt", () => {
  const people = ["Anna", "Ben Miller", "Ben Smith", "Zoë", "Dan"].map((name) => ({ name }));
  const suggest = (name: string) => suggestPerson(name, people)?.name ?? null;
  expect(["anna", "Anna Berg", "Ben", "Ben Miller", "Zoe K.", "Danny", "Ben Jones"].map(suggest)).toEqual(["Anna", "Anna", null, "Ben Miller", "Zoë", null, null]);
});

test("5,000 rows with 20 people don't take long", () => {
  const people = Array.from({ length: 20 }, (_, i) => `P${i}`);
  const rows = Array.from({ length: 5000 }, (_, n) => `2026-01-01,Row ${n},General,20.00,EUR,19.00${",-1.00".repeat(19)}`);
  const started = performance.now();
  expect(parse(`Date,Description,Category,Cost,Currency,${people.join(",")}\n\n${rows.join("\n")}\n`).rows).toHaveLength(5000);
  expect(performance.now() - started).toBeLessThan(2000);
});
