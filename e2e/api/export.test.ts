import { expect, test } from "bun:test";
import { sql } from "../support/database";
import { newGroup, newUser } from "../support/fixtures";

test("the export has every expense and payment, former members included", async () => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Café = 12", currency: "EUR", people: ["Ben", "Zed"] });
  const { Anna, Ben, Zed } = group.people;
  await group.addExpense({ paidBy: Anna, among: { [Anna]: 5, [Ben]: 7.5 }, cents: 1250, split: "exact", description: "=1+1, please" });
  await group.addExpense({ paidBy: { [Anna]: 400, [Ben]: 100 }, among: { [Ben]: 5 }, cents: 500, split: "exact", description: "Taxi" });
  await group.addExpense({ kind: "income", paidBy: Ben, among: { [Anna]: 1, [Ben]: 2 }, cents: 300, split: "exact", description: "Refund" });
  await group.addPayment(Ben, Anna, 750);
  await group.addPayment(Ben, Anna, 500);
  for (const id of [Ben, Zed]) await anna.must("PATCH", group.path(`/members/${id}`), { archived: true });

  const { status, text, headers } = await anna.send("GET", group.path("/export"));
  expect(status).toBe(200);
  expect(headers.get("content-type")).toBe("text/csv; charset=utf-8");
  expect(headers.get("cache-control")).toBe("private, no-store");
  expect(headers.get("content-disposition")).toBe(`attachment; filename="Caf_ = 12 expenses.csv"; filename*=UTF-8''Caf%C3%A9%20%3D%2012%20expenses.csv`);
  // fetch drops the byte order mark when it decodes the body, so csv.test.ts checks for it instead.
  expect(text.replace(/^\uFEFF/, "").split("\r\n")).toEqual([
    "Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna,Ben,Notes",
    `2026-06-01,Expense,"'=1+1, please",Food & drink,EUR,12.50,Anna,,5.00,7.50,`,
    "2026-06-01,Expense,Taxi,Food & drink,EUR,5.00,Anna 4.00 + Ben 1.00,,,5.00,",
    "2026-06-01,Income,Refund,Food & drink,EUR,3.00,Ben,,1.00,2.00,",
    "2026-06-02,Payment,,,EUR,7.50,Ben,Anna,,,",
    "2026-06-02,Payment,,,EUR,5.00,Ben,Anna,,,",
    "",
  ]);
});

test("nothing is left out of the export past 1,000 rows", async () => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben"] });
  const { Anna, Ben } = group.people;
  await sql`
    select save_expense(${group.id}, null, 'expense', 'Bulk ' || i, 100, jsonb_build_array(jsonb_build_object('member_id', ${Anna}::uuid, 'paid_cents', 100)), 'food', 'exact', date '2020-01-01' + i % 50, null,
      jsonb_build_array(jsonb_build_object('member_id', ${Ben}::uuid, 'share_cents', 100)))
    from generate_series(1, 1100) i`;
  await sql`insert into payments (group_id, from_member, to_member, amount_cents, note) select ${group.id}, ${Ben}, ${Anna}, 1, 'Paid ' || i from generate_series(1, 1050) i`;

  const rows = (await anna.send("GET", group.path("/export"))).text.trimEnd().split("\r\n").slice(1);
  expect(rows).toHaveLength(2150);
  expect(new Set(rows.map((r) => r.match(/Bulk \d+|Paid \d+/)?.[0])).size).toBe(2150);
  const dates = rows.map((r) => r.slice(0, 10));
  expect(dates).toEqual(dates.toSorted());
});
