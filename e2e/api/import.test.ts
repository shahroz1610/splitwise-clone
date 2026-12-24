import { describe, expect, test } from "bun:test";
import { memberStats } from "../../src/lib/balances";
import type { ImportPreview } from "../../src/lib/types";
import { groupRows, sql, untilWaitingFor } from "../support/database";
import { expense, type Group, newGroup, newUser } from "../support/fixtures";

const HEAD = "Date,Description,Category,Cost,Currency,Anna B.,Ben,Cleo\n\n";
const DINNER = "2026-07-04,Dinner,Dining out,30.00,EUR,20.00,-10.00,-10.00\n";
const PAID = "2026-07-05,Ben paid Anna,Payment,5.00,EUR,-5.00,5.00,0.00\n";
const HOTEL = "2026-07-06,Hotel,Hotel,90.00,EUR,20.00,10.00,-30.00\n";

/** What the new rows change for each person in the file, or null for someone who isn't on any. */
const changes = ({ people, rows }: ImportPreview) =>
  people.map((_, i) => rows.flatMap((r) => r.net.filter((n) => n.column === i)).reduce<number | null>((sum, n) => (sum ?? 0) + n.cents, null));

async function trip() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Trip", currency: "EUR", people: ["Ben"] });
  const p = group.people;
  const people: unknown[] = [{ member_id: p.Anna }, { member_id: p.Ben }, { name: "Cleo" }];
  const preview = (csv: string): Promise<ImportPreview> => anna.must("POST", group.path("/import/preview"), { csv });
  const load = (csv: string, who = people) => anna.send("POST", group.path("/import"), { csv, people: who });
  /** Everyone's balance by name, the way the app shows it. */
  const balances = async () => {
    const { members, expenses, payments } = await group.state();
    const stats = memberStats(
      members.map((m) => m.id),
      expenses,
      payments,
    );
    return Object.fromEntries(members.map((m) => [m.name, stats.get(m.id)?.net ?? 0]));
  };
  return { anna, group, p, people, preview, load, balances };
}

test("look at a file, import it, and everyone's balance is what Splitwise said", async () => {
  const { group, p, preview, load, balances } = await trip();
  const csv = `${HEAD + DINNER + PAID + HOTEL}2026-07-07,Taxi,Taxi,10.00,USD,5.00,-5.00,0.00\n2026-07-08,Snack,General,x,EUR,5.00,-5.00,0.00\n`;
  const before = await groupRows(group.id);
  const seen = await preview(csv);
  expect(await groupRows(group.id)).toEqual(before);
  expect(seen.people).toEqual([
    { name: "Anna B.", member_id: p.Anna },
    { name: "Ben", member_id: p.Ben },
    { name: "Cleo", member_id: null },
  ]);
  expect(changes(seen)).toEqual([3500, 500, -4000]);
  expect(seen.rows.map((r) => [r.line, r.type, r.cents, r.category, r.assumed, r.similar])).toEqual([
    [3, "expense", 3000, "food", false, false],
    [4, "payment", 500, "general", false, false],
    [5, "expense", 9000, "travel", true, false],
  ]);
  expect([seen.already, seen.skipped.map((r) => r.line), seen.problems.map((r) => r.line), seen.totals_differ]).toEqual([0, [6], [7], []]);

  const reply = await load(csv);
  expect([reply.status, reply.data]).toEqual([200, { expenses: 2, payments: 1 }]);
  expect(await balances()).toEqual({ Anna: 3500, Ben: 500, Cleo: -4000 });
  const { expenses, payments, activity } = await group.state();
  expect(expenses.find((e) => e.description === "Hotel")).toMatchObject({
    category: "travel",
    expense_date: "2026-07-06",
    amount_cents: 9000,
    split_type: "exact",
    schedule_id: null,
  });
  expect(expenses.find((e) => e.description === "Hotel")!.payers.map((x) => x.paid_cents)).toEqual([5000, 4000]);
  expect(payments).toMatchObject([{ from_member: p.Ben, to_member: p.Anna, amount_cents: 500, payment_date: "2026-07-05", note: "Ben paid Anna" }]);
  // One entry for all of it.
  expect(activity.map((a) => a.kind).filter((k) => !k.startsWith("member") && !k.startsWith("group"))).toEqual(["splitwise_imported"]);
  expect(activity[0]).toMatchObject({ message: "Imported 2 expenses and 1 payment from Splitwise, and added Cleo to the group", actor_name: "Anna" });
});

describe("importing again", () => {
  test("the same file adds nothing, whoever people are matched to", async () => {
    const { anna, group, p, preview, load } = await trip();
    const csv = HEAD + DINNER + PAID;
    await load(csv);
    const before = await groupRows(group.id);
    const cleo = (await group.state()).members.find((m) => m.name === "Cleo")!.id;
    expect(await preview(csv)).toMatchObject({ rows: [], already: 2, already_deleted: 0, missing: { count: 0 } });
    for (const people of [undefined, [], [{ member_id: p.Ben }, { member_id: cleo }, { member_id: p.Anna }], [{ name: "X" }, { name: "Y" }, { name: "Z" }]])
      expect((await anna.send("POST", group.path("/import"), { csv, people })).data).toEqual({ expenses: 0, payments: 0 });
    expect(await groupRows(group.id)).toEqual(before);
  });

  test("a longer export adds only what's new, and rows that are exactly alike count one by one", async () => {
    const { group, p, preview, load } = await trip();
    expect((await load(HEAD + DINNER + DINNER)).data).toEqual({ expenses: 2, payments: 0 });
    const cleo = (await group.state()).members.find((m) => m.name === "Cleo")!.id;
    const longer = `Date,Description,Category,Cost,Currency,Dan,Anna B.,Ben,Cleo\n\n${[DINNER, HOTEL, DINNER, DINNER].map((r) => r.replace("EUR,", "EUR,0.00,")).join("")}`;
    const seen = await preview(longer);
    expect([seen.already, seen.rows.map((r) => r.description), changes(seen)]).toEqual([2, ["Hotel", "Dinner"], [null, 4000, 0, -4000]]);
    expect((await load(longer, [null, { member_id: p.Anna }, { member_id: p.Ben }, { member_id: cleo }])).data).toEqual({ expenses: 2, payments: 0 });
    const { expenses, members } = await group.state();
    expect([expenses.length, members.length]).toEqual([4, 3]);
  });

  test("what was deleted since stays deleted, and the preview says so", async () => {
    const { anna, group, preview, load } = await trip();
    await load(HEAD + DINNER + PAID + HOTEL);
    const { expenses, payments } = await group.state();
    await anna.must("DELETE", group.path(`/expenses/${expenses[0].id}`));
    await anna.must("DELETE", group.path(`/payments/${payments[0].id}`));
    expect(await preview(HEAD + DINNER + PAID + HOTEL)).toMatchObject({ rows: [], already: 3, already_deleted: 2 });
    expect((await load(HEAD + DINNER + PAID + HOTEL)).data).toEqual({ expenses: 0, payments: 0 });
    expect((await group.state()).expenses).toHaveLength(1);
  });

  test("twice at the same moment adds everything once", async () => {
    const { group, load } = await trip();
    const replies = await Promise.all(Array.from({ length: 5 }, () => load(HEAD + DINNER + PAID)));
    expect(replies.map((r) => r.status)).toEqual(Array(5).fill(200));
    expect(replies.reduce((sum, r) => sum + r.data.expenses, 0)).toBe(1);
    const { expenses, payments, members, activity } = await group.state();
    expect([expenses.length, payments.length, members.length, activity.filter((a) => a.kind === "splitwise_imported").length]).toEqual([1, 1, 3, 1]);
  });

  test("one that has to wait for another sees what that one added", async () => {
    const { anna, group, p } = await trip();
    const row = {
      key: "a".repeat(64),
      type: "expense",
      description: "x",
      cents: 100,
      category: "food",
      date: "2026-07-04",
      notes: null,
      payers: [{ member_id: p.Anna, cents: 100 }],
      splits: [{ member_id: p.Ben, cents: 100 }],
    };
    const call = (db: typeof sql) => db`select import_splitwise(${group.id}, 'EUR', '[]', ${JSON.stringify([row])}::text::jsonb, 'Anna') as done`.then((r) => r[0].done);
    const second = await sql.begin(async (tx) => {
      expect(await call(tx)).toEqual({ expenses: 1, payments: 0 });
      const waiting = call(sql);
      await untilWaitingFor(tx);
      return { waiting };
    });
    expect(await second.waiting).toEqual({ expenses: 0, payments: 0 });
    expect((await anna.must("GET", group.path("/state"))).expenses).toHaveLength(1);
    // The same row twice in one call is a mistake, and then nothing is saved.
    const before = await groupRows(group.id);
    const twice = JSON.stringify([
      { ...row, key: "b".repeat(64) },
      { ...row, key: "b".repeat(64) },
    ]);
    expect(sql`select import_splitwise(${group.id}, 'EUR', '[]', ${twice}::text::jsonb, 'Anna')`.execute()).rejects.toThrow("splitwise_rows_pkey");
    expect(await groupRows(group.id)).toEqual(before);
  });

  test("something like it that was typed in, or whose people were renamed since, is pointed out", async () => {
    const { group, p, preview, load } = await trip();
    await group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 3000, description: "dinner" });
    await sql`update expenses set expense_date = '2026-07-04' where group_id = ${group.id}`;
    expect((await preview(HEAD + DINNER + HOTEL)).rows.map((r) => r.similar)).toEqual([true, false]);
    await load(HEAD + HOTEL + PAID);
    expect((await preview(HEAD.replace("Ben", "Benjamin") + HOTEL + PAID)).rows.map((r) => r.similar)).toEqual([true, true]);
  });
});

describe("what one person paid for one other, with something else like it on the same day", () => {
  const [TAXI, COFFEE] = ["Taxi", "Coffee"].map((what) => `2026-07-05,${what},General,5.00,EUR,5.00,-5.00,0.00\n`);
  const there = async (group: Group) => (await group.state()).expenses.map((e) => e.description).toSorted();

  test("a new one that comes first in the file is the one that's added", async () => {
    const { group, load, preview } = await trip();
    await load(HEAD + TAXI);
    expect((await preview(HEAD + COFFEE + TAXI)).rows.map((r) => r.description)).toEqual(["Coffee"]);
    await load(HEAD + COFFEE + TAXI);
    expect(await there(group)).toEqual(["Coffee", "Taxi"]);
  });

  test("a file with only the new one adds it", async () => {
    const { group, load } = await trip();
    await load(HEAD + TAXI);
    await load(HEAD + COFFEE);
    expect(await there(group)).toEqual(["Coffee", "Taxi"]);
  });

  test("it's added too if the other one was deleted here", async () => {
    const { anna, group, load } = await trip();
    await load(HEAD + TAXI);
    await anna.must("DELETE", group.path(`/expenses/${(await group.state()).expenses[0].id}`));
    await load(HEAD + COFFEE);
    expect(await there(group)).toEqual(["Coffee"]);
    await load(HEAD + COFFEE + TAXI);
    expect(await there(group)).toEqual(["Coffee"]);
  });

  test("payments that come back as expenses, in a language whose word for them isn't known, are pointed out", async () => {
    const { load, preview } = await trip();
    // Two on one day, and one the other way round.
    const back = PAID.replace("-5.00,5.00", "5.00,-5.00");
    expect((await load(HEAD + PAID + PAID + back)).data).toEqual({ expenses: 0, payments: 3 });
    const other = (HEAD + PAID + PAID + back).replaceAll("Ben paid Anna,Payment", "Ben fizetett,Kifizetés");
    const seen = await preview(other);
    expect(seen.rows.map((r) => [r.type, r.similar])).toEqual(Array(3).fill(["expense", true]));
    expect(seen.missing.count).toBe(3);
  });
});

describe("rows that may be there already", () => {
  const rent = (month: string) => `2026-${month}-01,Rent,Rent,900.00,EUR,450.00,-450.00,0.00\n`;

  test("are pointed out by amount and people, whatever they're called and whenever they were", async () => {
    const { group, p, preview, load } = await trip();
    // The same amount for the same people, by hand, with another date and name.
    await group.addExpense({ paidBy: p.Anna, among: [p.Anna, p.Ben], cents: 90000, description: "Flat" });
    const lines = async (csv: string) => (await preview(csv)).rows.filter((r) => r.similar).map((r) => r.date);
    // Only the closest one: it's from the 1st of June.
    expect(await lines(HEAD + rent("04") + rent("05") + rent("06") + rent("07"))).toEqual(["2026-06-01"]);
    // Someone else owes it.
    expect(await lines(HEAD + rent("06").replace("-450.00,0.00", "0.00,-450.00"))).toEqual(["2026-06-01"]);
    expect(await lines(HEAD + rent("06").replace("450.00,-450.00", "-450.00,450.00"))).toEqual([]);
    expect(await lines(HEAD + rent("06").replace("900.00", "901.00"))).toEqual([]);
    // What came from another row of this file isn't another one of it.
    await load(HEAD + rent("08"));
    expect(await lines(HEAD + rent("08") + rent("09") + rent("10"))).toEqual(["2026-09-01"]);
  });

  test("ones that were changed on Splitwise: the old one is gone from the file, and the new one is like it", async () => {
    const { group, preview, load } = await trip();
    await load(HEAD + DINNER + PAID + HOTEL);
    expect((await preview(HEAD + DINNER + PAID + HOTEL)).missing).toEqual({ count: 0, examples: [] });
    const seen = await preview(HEAD + DINNER.replace("Dinner", "Supper").replace("07-04", "07-03") + PAID);
    expect(seen.missing).toEqual({
      count: 2,
      examples: [
        { date: "2026-07-06", description: "Hotel", cents: 9000 },
        { date: "2026-07-04", description: "Dinner", cents: 3000 },
      ],
    });
    expect(seen.rows.map((r) => [r.description, r.similar])).toEqual([["Supper", true]]);
    // One that was deleted here doesn't count twice, whatever happened to it there.
    const hotel = (await group.state()).expenses.find((e) => e.description === "Hotel")!;
    await group.owner.must("DELETE", group.path(`/expenses/${hotel.id}`));
    expect((await preview(HEAD + DINNER + PAID)).missing.count).toBe(0);
  });

  test("can be left out, which the server checks", async () => {
    const { anna, group, p, balances } = await trip();
    const load = (leave_out: unknown, people: unknown[] = [{ member_id: p.Anna }, { member_id: p.Ben }, null]) =>
      anna.send("POST", group.path("/import"), { csv: HEAD + DINNER + PAID, people, leave_out });
    const before = await groupRows(group.id);
    for (const bad of ["3", 3, [1], [5], ["3"], [null], [3, 99]]) expect((await load(bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await load([3, 4])).data).toEqual({ expenses: 0, payments: 0 });
    expect(await groupRows(group.id)).toEqual(before);
    // Cleo is only on the one that's left out, so nobody has to say who she is.
    expect((await load([3])).data).toEqual({ expenses: 0, payments: 1 });
    expect(await balances()).toEqual({ Anna: -500, Ben: 500 });
    expect((await load([], [{ member_id: p.Anna }, { member_id: p.Ben }, { name: "Cleo" }])).data).toEqual({ expenses: 1, payments: 0 });
  });
});

describe("refused, with nothing saved", () => {
  test("people who aren't matched, or not to one person each", async () => {
    const { anna, group, p, load } = await trip();
    const other = await newGroup(anna, { name: "Other" });
    await anna.must("POST", group.path("/members"), { name: "Dora" });
    const dora = (await group.state()).members.find((m) => m.name === "Dora")!.id;
    await anna.must("PATCH", group.path(`/members/${dora}`), { archived: true });
    const before = await groupRows(group.id);
    const [A, B, C] = [{ member_id: p.Anna }, { member_id: p.Ben }, { name: "Cleo" }];
    for (const [people, status] of [
      [undefined, 400],
      ["x", 400],
      [[A, B], 400],
      [[A, B, {}], 400],
      [[A, A, C], 400],
      [[A, B, { member_id: other.people.Anna }], 400],
      [[A, B, { member_id: "x" }], 400],
      [[A, B, { member_id: dora }], 400],
      [[A, B, { name: "" }], 400],
      [[A, B, { name: "x".repeat(61) }], 400],
      [[A, B, { name: "ben" }], 409],
      [[A, B, { name: "Dora" }], 409],
      [[A, { name: "New" }, { name: "new" }], 409],
    ] as [unknown, number][])
      expect((await anna.send("POST", group.path("/import"), { csv: HEAD + DINNER, people })).status, JSON.stringify(people)).toBe(status);
    expect(await groupRows(group.id)).toEqual(before);
    expect((await load(HEAD + DINNER)).status).toBe(200);
  });

  test("files that are too big, or aren't one", async () => {
    const { anna, group } = await trip();
    const before = await groupRows(group.id);
    for (const path of ["/import", "/import/preview"]) {
      for (const csv of ["", null, 5, "hello", `${HEAD}"`, undefined]) expect((await anna.send("POST", group.path(path), { csv })).status).toBe(400);
      expect((await anna.send("POST", group.path(path), { csv: HEAD + DINNER.repeat(40_000) })).status).toBe(413);
      expect((await anna.send("POST", group.path(path), { csv: HEAD + DINNER.repeat(5001) })).status).toBe(400);
    }
    expect(await groupRows(group.id)).toEqual(before);
  });

  test("a row that fails takes all the others with it", async () => {
    const { anna, group, p } = await trip();
    const other = await newGroup(anna, { name: "Other" });
    const before = await groupRows(group.id);
    const good = {
      key: "a".repeat(64),
      type: "expense",
      description: "x",
      cents: 100,
      category: "food",
      date: "2026-07-04",
      notes: null,
      payers: [{ member_id: p.Anna, cents: 100 }],
      splits: [{ member_id: p.Ben, cents: 100 }],
    };
    const run = (bad: object) =>
      sql`select import_splitwise(${group.id}, 'EUR', '[]', ${JSON.stringify([good, { ...good, key: "b".repeat(64), ...bad }])}::text::jsonb, 'Anna')`.execute();
    expect(run({ splits: [{ member_id: p.Ben, cents: 99 }] })).rejects.toThrow("do not add up");
    expect(run({ payers: [{ member_id: crypto.randomUUID(), cents: 100 }] })).rejects.toThrow("expense_payers_member_fkey");
    expect(run({ splits: [{ member_id: other.people.Anna, cents: 100 }] })).rejects.toThrow("outside the group");
    expect(run({ description: "" })).rejects.toThrow();
    expect(await groupRows(group.id)).toEqual(before);
  });

  test("the group's currency was changed in between", async () => {
    const { group } = await trip();
    const [{ done }] = await sql`select import_splitwise(${group.id}, 'USD', '[]', '[]', 'Anna') as done`;
    expect(done).toBeNull();
  });
});

test("categories that were removed become General, and nothing else about old expenses changes", async () => {
  const { anna, group, p, load } = await trip();
  await anna.must("POST", group.path("/expenses"), expense({ paidBy: p.Anna, among: [p.Ben] }));
  const [old] = (await group.state()).expenses;
  await anna.must("DELETE", group.path("/categories/travel"));
  await load(HEAD + HOTEL);
  const { expenses } = await group.state();
  expect(expenses.find((e) => e.description === "Hotel")!.category).toBe("general");
  expect(expenses.find((e) => e.id === old.id)).toEqual(old);
});

test("3,000 rows are quick, and right", async () => {
  const { load, preview, balances } = await trip();
  const rows = Array.from({ length: 3000 }, (_, n) => (n % 10 ? DINNER.replace("Dinner", `Dinner ${n}`) : PAID)).join("");
  const started = performance.now();
  expect((await preview(HEAD + rows)).rows).toHaveLength(3000);
  expect((await load(HEAD + rows)).data).toEqual({ expenses: 2700, payments: 300 });
  expect(performance.now() - started).toBeLessThan(10_000);
  expect(await balances()).toEqual({ Anna: 2700 * 2000 - 300 * 500, Ben: 300 * 500 - 2700 * 1000, Cleo: -2700 * 1000 });
}, 60_000);

test("5,000 rows that are like 5,000 others are found quickly, or found not to be the same people", async () => {
  const { load, preview } = await trip();
  await load(HEAD + DINNER.repeat(5000));
  const seen = async (row: string) => {
    const started = performance.now();
    const { rows } = await preview(HEAD + row.repeat(5000));
    expect(performance.now() - started).toBeLessThan(5000);
    return rows.filter((r) => r.similar).length;
  };
  expect(await seen(DINNER.replace("Dinner", "Supper"))).toBe(5000);
  expect(await seen(DINNER.replace("Dinner", "Supper").replace("20.00,-10.00", "-10.00,20.00"))).toBe(0);
}, 60_000);
