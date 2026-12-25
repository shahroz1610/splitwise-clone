import { describe, expect, test } from "bun:test";
import { convert, decimalsOf, PAID_IN } from "../../src/lib/currency";
import { CURRENCIES } from "../../src/lib/money";
import type { Expense, PickLink, PickView, SavedBill } from "../../src/lib/types";
import { Client } from "../support/client";
import { groupRows, sql, untilWaitingFor, userId } from "../support/database";
import { setRate, timesAsked } from "../support/fake-rates";
import { expense, itemized, newGroup, newUser, paidIn, schedule } from "../support/fixtures";
import { Device } from "../support/push";

const DAY = "2026-05-29";
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** A group in rupees that's in Thailand. */
async function trip() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Thailand", currency: "INR", people: ["Ben", "Cleo"] });
  const { Anna, Ben, Cleo } = group.people;
  const add = async (body: object): Promise<string> => (await anna.must("POST", group.path("/expenses"), body)).id;
  const change = (id: string, body: object) => anna.must("PUT", group.path(`/expenses/${id}`), body);
  const get = async (id: string) => (await group.state()).expenses.find((e) => e.id === id)!;
  const bill = (id: string): Promise<SavedBill> => anna.must("GET", group.path(`/expenses/${id}/bill`));
  /** 1,000.50 baht that three people share, at 2.7261. */
  const dinner = () => paidIn("THB", "2.7261", expense({ paidBy: Anna, among: [Anna, Ben, Cleo], cents: 100_050 }), { day: DAY });
  return { anna, group, Anna, Ben, Cleo, add, change, get, bill, dinner };
}

/** What a form that shows an expense sends when it's saved without a change. */
function unchanged(e: Expense, bill?: SavedBill) {
  const { original } = e;
  return {
    kind: e.kind,
    description: e.description,
    amount_cents: e.amount_cents,
    original: original && { ...original, to: "INR" },
    payers: e.payers.map((p) => ({ member_id: p.member_id, paid_cents: p.original_amount ?? p.paid_cents })),
    category: e.category,
    split_type: e.split_type,
    expense_date: e.expense_date,
    notes: e.notes,
    entries: bill ? [] : e.splits.map((s) => ({ member_id: s.member_id, value: s.original_amount === undefined ? (s.input_value ?? 0) : s.original_amount / 100 })),
    bill: bill?.original ?? null,
  };
}
const shares = (e: Expense) => Object.fromEntries(e.splits.map((s) => [s.member_id, s.share_cents]));
const sum = (parts: number[]) => parts.reduce((a, b) => a + b, 0);

describe("an expense in another currency", () => {
  test("is stored with what was paid and the rate, and counts in the group's currency", async () => {
    const { anna, group, Anna, Ben, Cleo, add, get, dinner } = await trip();
    const id = await add(dinner());
    const saved = await get(id);
    expect(saved).toMatchObject({
      amount_cents: 272_746,
      original: { currency: "THB", amount: 100_050, rate: "2.7261", rate_date: DAY },
      payers: [{ member_id: Anna, paid_cents: 272_746, original_amount: 100_050 }],
    });
    // As for any other: the leftover cent goes to the first.
    expect(shares(saved)).toEqual({ [Anna]: 90_916, [Ben]: 90_915, [Cleo]: 90_915 });
    expect(saved.splits.some((s) => "original_amount" in s)).toBe(false);
    expect((await anna.must("GET", "/api/groups")).groups[0].net_cents).toBe(272_746 - 90_916);
    expect((await group.state()).activity[0].message.replace(/\s/g, " ")).toBe("Added “Dinner” — ₹2,727.46 (THB 1,000.50) paid by Anna");
    // Nothing of this is there for the others.
    expect(await get(await group.addExpense({ paidBy: Anna, among: [Ben] }))).not.toHaveProperty("original");
  });

  test("can have parts in the other currency, which add up to the cent in the group's", async () => {
    const { Anna, Ben, Cleo, add, get } = await trip();
    const id = await add(
      paidIn("THB", "2.7261", expense({ paidBy: { [Anna]: 33_333, [Ben]: 66_667 }, among: { [Anna]: 333.33, [Ben]: 333.33, [Cleo]: 333.34 }, cents: 100_000, split: "exact" })),
    );
    const saved = await get(id);
    expect(saved.amount_cents).toBe(272_610);
    expect(saved.payers).toEqual([
      { member_id: Ben, paid_cents: 181_741, original_amount: 66_667 },
      { member_id: Anna, paid_cents: 90_869, original_amount: 33_333 },
    ]);
    expect(sum(Object.values(shares(saved)))).toBe(272_610);
    expect(saved.splits.map((s) => s.original_amount)).toEqual([33_333, 33_333, 33_334]);
    // What the version before this one shows is what they come to in rupees.
    for (const s of saved.splits) expect(s.input_value).toBe(s.share_cents / 100);
  });

  test("can be split by item, with the bill as it's printed", async () => {
    const { Anna, Ben, Cleo, add, get, bill } = await trip();
    const items: Parameters<typeof itemized>[0]["items"] = [
      ["Curry", 18_000, [Anna]],
      ["Rice", 1500, [Anna, Ben]],
      ["Beer", 9900, [Ben, Cleo]],
    ];
    const id = await add(paidIn("THB", "2.7261", itemized({ paidBy: Ben, items, tax: 2058, tip: 2000, discount: 1000 })));
    const saved = await get(id);
    const { original, updated_at, ...converted } = await bill(id);
    expect(saved.original?.amount).toBe(32_458);
    expect(original).toEqual({
      items: items.map(([name, amount_cents, people]) => ({ id: expect.any(String), name, amount_cents, member_ids: people.toSorted() })),
      tax_cents: 2058,
      tip_cents: 2000,
      discount_cents: 1000,
    });
    expect(converted.items.map((i) => i.id)).toEqual(original!.items.map((i) => i.id));
    expect(sum(converted.items.map((i) => i.amount_cents)) + converted.tax_cents + converted.tip_cents - converted.discount_cents).toBe(saved.amount_cents);
    expect(sum(Object.values(shares(saved)))).toBe(saved.amount_cents);
    expect(await bill(await add(itemized({ paidBy: Ben, items })))).not.toHaveProperty("original");
  });

  test("stays exactly the same when it's saved again, however it's split", async () => {
    const { group, Anna, Ben, Cleo, add, change, get, bill, dinner } = await trip();
    const all = [Anna, Ben, Cleo];
    const among = (values: number[]) => Object.fromEntries(all.map((id, i) => [id, values[i]]));
    const rate = "2.71828182845904";
    for (const body of [
      dinner(),
      paidIn("THB", rate, expense({ paidBy: among([10_001, 10_001, 10_001]), among: among([100.01, 100.01, 100.01]), cents: 30_003, split: "exact" })),
      paidIn("THB", rate, expense({ paidBy: Ben, among: among([33.3, 33.3, 33.4]), cents: 77_777, split: "percent" })),
      paidIn("THB", rate, expense({ paidBy: Cleo, among: among([1, 2, 4]), cents: 1, split: "shares" })),
      paidIn("THB", rate, itemized({ paidBy: Anna, items: [["A", 1, all], ["B", 1, all], ["C", 333, [Ben]]], tax: 7, tip: 1, discount: 11 })), // biome-ignore format: a table
    ]) {
      const id = await add(body);
      const rows = async () => {
        const { expenses, payers, splits, items } = await groupRows(group.id);
        return JSON.stringify([expenses, payers, splits, items]).replace(/"updated_at": ?"[^"]*"/g, "");
      };
      const before = await rows();
      for (let i = 0; i < 2; i++) {
        const now = await get(id);
        await change(id, unchanged(now, now.split_type === "itemized" ? await bill(id) : undefined));
        expect(await rows()).toBe(before);
      }
    }
  });

  test("money that came back works the same way", async () => {
    const { anna, Anna, Ben, add, get } = await trip();
    const saved = await get(await add(paidIn("THB", "2.5", expense({ kind: "income", paidBy: Anna, among: [Anna, Ben], cents: 1000, description: "Deposit" }))));
    expect(saved).toMatchObject({ kind: "income", amount_cents: 2500, original: { amount: 1000 } });
    expect((await anna.must("GET", "/api/groups")).groups[0].net_cents).toBe(-1250);
  });

  test("in a currency without decimals or with three, and in a group that counts in yen", async () => {
    const { Anna, Ben, add, get } = await trip();
    const two = (cents: number) => expense({ paidBy: Anna, among: [Anna, Ben], cents });
    expect(await get(await add(paidIn("JPY", "0.57283", two(1500))))).toMatchObject({ amount_cents: 85_925, original: { amount: 1500 } });
    expect(await get(await add(paidIn("KWD", "298.01", expense({ paidBy: Anna, among: { [Anna]: 1.005, [Ben]: 11.34 }, cents: 12_345, split: "exact" }))))).toMatchObject({
      amount_cents: 367_893,
      splits: [{ original_amount: 1005 }, { original_amount: 11_340 }],
    });

    const yuki = await newUser("Yuki");
    const group = await newGroup(yuki, { currency: "JPY", people: ["Ben"] });
    const body = paidIn("USD", "157.31", expense({ paidBy: group.people.Yuki, among: [group.people.Ben], cents: 1010 }), { to: "JPY" });
    await yuki.must("POST", group.path("/expenses"), body);
    expect((await group.state()).expenses[0].amount_cents).toBe(158_900);
  });

  test("is refused if its amounts don't belong together, and nothing is saved", async () => {
    const { anna, group, Anna, Ben, dinner } = await trip();
    const good = dinner();
    const { original } = good;
    const exact = paidIn("THB", "2", expense({ paidBy: Anna, among: { [Anna]: 5, [Ben]: 5 }, cents: 1000, split: "exact" }));
    for (const [body, status, message] of [
      [{ ...good, amount_cents: 272_745 }, 400, "At that exchange rate"],
      // What it was in baht, as if nothing was converted.
      [{ ...good, amount_cents: 100_050 }, 400, "At that exchange rate"],
      [{ ...good, original: { ...original, rate: "2.7262" } }, 400, "At that exchange rate"],
      [{ ...good, original: { ...original, rate: 2.7261 } }, 400, "Enter the exchange rate"],
      [{ ...good, original: { ...original, rate: "2.72610" } }, 400, "Enter the exchange rate"],
      [{ ...good, original: { ...original, rate: "-2" } }, 400, "Enter the exchange rate"],
      [{ ...good, original: { ...original, currency: "INR" } }, 400, "nothing to convert"],
      [{ ...good, original: { ...original, currency: "thb" } }, 400, "Choose the currency"],
      [{ ...good, original: { ...original, amount: "100050" } }, 400, "greater than zero"],
      [{ ...good, original: { ...original, rate_date: "2026-02-30" } }, 400, "valid date"],
      // It would say that this was looked up for a day that nobody can know yet, or that there's nothing for.
      [{ ...good, original: { ...original, rate_date: "2199-01-01" } }, 400, "The exchange rate can't be from that day."],
      [{ ...good, original: { ...original, rate_date: inDays(1) } }, 400, "The exchange rate can't be from that day."],
      [{ ...good, original: { ...original, rate_date: "1999-01-01" } }, 400, "The exchange rate can't be from that day."],
      [{ ...good, original: { ...original, to: "EUR" } }, 409, "The group's currency was changed to INR"],
      [{ ...good, original: {} }, 409, "The group's currency was changed"],
      [{ ...good, payers: [{ member_id: Anna, paid_cents: 272_746 }] }, 400, "over the total"],
      [
        {
          ...exact,
          entries: [
            { member_id: Anna, value: 5 },
            { member_id: Ben, value: 5.01 },
          ],
        },
        400,
        "0.01 over the total",
      ],
      [
        { ...paidIn("THB", "2", itemized({ paidBy: Anna, items: [["Tea", 1000, [Ben]]] })), bill: { items: [{ name: "Tea", amount_cents: 2000, member_ids: [Ben] }] } },
        400,
        "come to 20.00, but the amount is 10.00",
      ],
      [paidIn("VND", "0.00356", expense({ paidBy: { [Anna]: 1, [Ben]: 99_999 }, among: [Anna], cents: 100_000 })), 400, "What Anna paid comes to nothing in INR"],
    ] as const) {
      // biome-ignore format: a table
      const reply = await anna.send("POST", group.path("/expenses"), body);
      expect([reply.status, reply.data.error], message).toEqual([status, expect.stringContaining(message)]);
    }
    expect((await group.state()).expenses).toEqual([]);
  });

  test("is refused if something on the bill is too much in the group's currency", async () => {
    const { anna, group, Anna } = await trip();
    // What's left of it is small enough.
    const body = paidIn("THB", "1000000", itemized({ paidBy: Anna, items: [["Everything", 1e13, [Anna]]], discount: 1e13 - 1 }));
    const reply = await anna.send("POST", group.path("/expenses"), body);
    expect([reply.status, reply.data.error]).toEqual([400, "At that rate an amount on the bill is too large."]);
    expect((await group.state()).expenses).toEqual([]);
  });

  test("a new rate or total is saved, and going back to the group's currency leaves nothing behind", async () => {
    const { group, Anna, Ben, Cleo, add, change, get, bill, dinner } = await trip();
    const id = await add(dinner());
    await change(id, paidIn("THB", "2.8", expense({ paidBy: Anna, among: [Anna, Ben, Cleo], cents: 100_050 })));
    expect(await get(id)).toMatchObject({ amount_cents: 280_140, original: { rate: "2.8", rate_date: null } });

    const items = (cents: number) => itemized({ paidBy: Anna, items: [["Tea", cents, [Ben]]] });
    await change(id, paidIn("THB", "2.8", items(100_050)));
    expect((await bill(id)).original?.items).toHaveLength(1);
    await change(id, items(280_140));
    expect(await bill(id)).not.toHaveProperty("original");
    const { expenses, payers, splits, items: rows } = (await groupRows(group.id)) as Record<string, Record<string, unknown>[]>;
    for (const row of [...expenses, ...payers, ...splits, ...rows])
      for (const [column, value] of Object.entries(row)) if (/^(original_|rate)/.test(column)) expect(value, column).toBeNull();
  });

  test("keeps everything while it's deleted, and says what it was", async () => {
    const { anna, group, add, get, dinner } = await trip();
    const id = await add(dinner());
    const before = await get(id);
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    const [deleted] = (await group.state()).activity;
    expect(deleted.message.replace(/\s/g, " ")).toBe("Deleted “Dinner” — ₹2,727.46 (THB 1,000.50)");
    await anna.must("POST", group.path(`/activity/${deleted.id}/restore`));
    expect(await get(id)).toEqual(before);
  });

  test("can be paid back like any other, in the group's currency", async () => {
    const { group, Anna, Ben, add, change, get, dinner } = await trip();
    const id = await add(dinner());
    await group.addPayment(Ben, Anna, 90_915, { [id]: 90_915 });
    // At a lower rate Ben owes less, so less of the payment is for it.
    await change(id, paidIn("THB", "2", expense({ paidBy: Anna, among: Object.values(group.people), cents: 100_050 })));
    const { payments } = await group.state();
    expect(payments[0]).toMatchObject({ amount_cents: 90_915, parts: [{ expense_id: id, amount_cents: shares(await get(id))[Ben] }] });
  });

  test("is in the export in columns of their own, after the ones that are always there", async () => {
    const { anna, group, Anna, Ben, add, dinner } = await trip();
    const lines = async () => (await anna.send("GET", group.path("/export"))).text.replace(/^\uFEFF/, "").split("\r\n");
    await group.addExpense({ paidBy: Anna, among: [Ben], description: "Visa" });
    expect((await lines())[0]).toBe("Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna,Ben,Cleo,Notes");
    await add(dinner());
    await add(paidIn("JPY", "0.57283", expense({ paidBy: Anna, among: [Ben], cents: 1500, description: "Snacks" })));
    await group.addPayment(Ben, Anna, 100);
    expect(await lines()).toEqual([
      "Date,Type,Description,Category,Currency,Amount,Paid by,Paid to,Anna,Ben,Cleo,Notes,Original currency,Original amount,Exchange rate",
      "2026-06-01,Expense,Visa,Food & drink,INR,10.00,Anna,,,10.00,,,,,",
      "2026-06-01,Expense,Dinner,Food & drink,INR,2727.46,Anna,,909.16,909.15,909.15,,THB,1000.50,2.7261",
      "2026-06-01,Expense,Snacks,Food & drink,INR,859.25,Anna,,,859.25,,,JPY,1500,0.57283",
      "2026-06-02,Payment,,,INR,1.00,Ben,Anna,,,,,,,",
      "",
    ]);
  });

  test("can't repeat, because nobody knows the rates to come", async () => {
    const { anna, group, Anna, Ben } = await trip();
    const body = paidIn("THB", "2", schedule({ paidBy: Anna, among: [Ben] }));
    const reply = await anna.send("POST", group.path("/schedules"), body);
    expect([reply.status, reply.data.error]).toEqual([400, "An expense that repeats has to be in the group's currency."]);
    expect((await group.state()).schedules).toEqual([]);
  });

  test("people are told in both currencies", async () => {
    const { group, add, dinner } = await trip();
    const ben = await newUser("Ben");
    await group.join(ben, "Ben");
    const device = new Device();
    await ben.must("PUT", "/api/push", { subscription: device.subscription, hide_details: false });
    await add(dinner());
    const [message] = await device.messages(1);
    expect(message.body.replace(/\s/g, " ")).toBe("Anna added “Dinner” — ₹2,727.46 (THB 1,000.50). You owe ₹909.15.");
  });
});

test("people with a link see the bill as it's printed, and what they pick stays when only the rate changes", async () => {
  const { anna, group, Anna, Ben, add, change, bill } = await trip();
  const body = (rate: string, name = "Curry") => paidIn("THB", rate, itemized({ paidBy: Anna, items: [[name, 18_000, [Anna]], ["Rice", 1500, [Anna]]], tip: 500 })); // biome-ignore format: short
  const id = await add(body("2.7261"));
  const { token } = ((await anna.must("POST", group.path(`/expenses/${id}/link`), {})) as { link: PickLink }).link;
  const visitor = new Client();
  const view: PickView = await visitor.must("POST", "/api/picks/open", { token });
  const [curry, rice] = view.bill.items;
  expect(view.bill).toMatchObject({
    currency: "INR",
    original: { currency: "THB", amount: 20_000, tax_cents: 0, tip_cents: 500, discount_cents: 0, items: { [curry.id]: 18_000, [rice.id]: 1500 } },
  });
  // For pages from before, all of it is there in rupees.
  expect(curry.amount_cents + rice.amount_cents + view.bill.tip_cents).toBe(54_522);
  await visitor.must("PUT", "/api/picks", { token, member_id: Ben, item_ids: [curry.id], version: view.version, seen: [] });

  // Another rate changes what everything comes to, and a name was corrected. It's still the same item, because the bill has the same price for it.
  const saved = (await bill(id)).original!;
  const next = body("2.8", "Red curry");
  await change(id, { ...next, bill: { ...next.bill, items: next.bill.items.map((i, n) => ({ ...i, id: saved.items[n].id })) } });
  const now: PickView = await visitor.must("POST", "/api/picks/open", { token });
  expect(now.picks).toEqual({ [Ben]: [curry.id] });
  expect(now.version).not.toBe(view.version);

  // Used up, it's an expense in baht as before.
  const { link } = (await anna.must("GET", group.path(`/expenses/${id}/link`))) as { link: PickLink };
  await change(id, { ...body("2.8"), picks: { version: link.picks_version, updated_at: link.updated_at } });
  expect((await group.state()).expenses[0].original).toMatchObject({ currency: "THB", rate: "2.8" });
  expect(((await anna.must("GET", group.path(`/expenses/${id}/link`))) as { link: null }).link).toBeNull();
});

describe("the group's currency", () => {
  const REFUSED = "This group has expenses that were paid in another currency, with an exchange rate into INR.";

  test("can't change while an expense has a rate into it, also a deleted one", async () => {
    const { anna, group, add, change, Anna, Ben, dinner } = await trip();
    const patch = (body: object) => anna.send("PATCH", group.path("/settings"), body);
    const id = await add(dinner());
    for (const step of ["there", "deleted"]) {
      const reply = await patch({ currency: "EUR", group_name: "Changed" });
      expect([reply.status, reply.data.error], step).toEqual([409, expect.stringContaining(REFUSED)]);
      expect((await group.state()).settings).toMatchObject({ currency: "INR", group_name: "Thailand" });
      if (step === "there") await anna.must("DELETE", group.path(`/expenses/${id}`));
    }
    // Neither staying in it nor changing anything else is a problem.
    expect((await patch({ currency: "INR", group_name: "Trip" })).status).toBe(200);
    await anna.must("POST", group.path(`/activity/${(await group.state()).activity.find((a) => a.kind === "expense_deleted")!.id}/restore`));
    await change(id, expense({ paidBy: Anna, among: [Ben] }));
    expect((await patch({ currency: "EUR" })).status).toBe(200);
  });

  test("and saving one at that moment: one of the two waits for the other", async () => {
    const { anna, group, dinner } = await trip();
    // The change comes first, so the expense is refused.
    let saving: ReturnType<typeof anna.send> | undefined;
    await sql.begin(async (tx) => {
      await tx`update groups set currency = 'EUR' where id = ${group.id}`;
      saving = anna.send("POST", group.path("/expenses"), dinner());
      await untilWaitingFor(tx);
    });
    expect(await saving).toMatchObject({ status: 409, data: { error: expect.stringContaining("The group's currency was changed since you opened this") } });
    expect((await group.state()).expenses).toEqual([]);

    // The expense comes first, so the change is.
    await anna.must("PATCH", group.path("/settings"), { currency: "INR" });
    const { Anna, Ben } = group.people;
    let changing: ReturnType<typeof anna.send> | undefined;
    await sql.begin(async (tx) => {
      await tx`select save_expense(${group.id}, null, 'expense', 'Tea', 200, ${JSON.stringify([{ member_id: Anna, paid_cents: 200, original_amount: 100 }])}::text::jsonb, 'food', 'equal',
        '2026-01-01', null, ${JSON.stringify([{ member_id: Ben, share_cents: 200 }])}::text::jsonb, p_original => '{"currency": "THB", "to": "INR", "amount": 100, "rate": "2"}'::jsonb)`;
      changing = anna.send("PATCH", group.path("/settings"), { currency: "EUR" });
      await untilWaitingFor(tx);
    });
    expect((await changing)!.status).toBe(409);
    expect((await group.state()).settings.currency).toBe("INR");
  });
});

describe("the database", () => {
  const refusal = (statement: PromiseLike<unknown>) =>
    Promise.resolve(statement).then(
      () => null,
      (err: Error) => err.message,
    );

  test("knows the same currencies and converts the same way as the app", async () => {
    const rows: { currency: string; decimals: number }[] = await sql`
      select c as currency, currency_decimals(c) as decimals from jsonb_array_elements_text(${JSON.stringify(PAID_IN)}::text::jsonb) as c`;
    expect(rows.map((r) => [r.currency, r.decimals])).toEqual(PAID_IN.map((c) => [c, decimalsOf(c)]));

    const upTo = (n: number) => Math.floor(Math.random() * n);
    const cases = Array.from({ length: 20_000 }, (_, id) => {
      const places = upTo(15);
      const digits = String(1 + upTo(10 ** (1 + upTo(Math.min(9, places + 4))))).padStart(places + 1, "0");
      const rate = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
      // Many that are exactly half, which is where two rules would differ.
      return { id, amount: 1 + upTo(10 ** (1 + upTo(9))), currency: PAID_IN[upTo(PAID_IN.length)], rate: id % 3 ? rate : `${upTo(9)}.5`, to: CURRENCIES[upTo(CURRENCIES.length)] };
    });
    const converted: { id: number; cents: string }[] = await sql`
      select x.id, converted_cents(x.amount, x.currency, x.rate, x.to)::text as cents
        from jsonb_to_recordset(${JSON.stringify(cases)}::text::jsonb) as x (id int, amount bigint, currency text, rate numeric, "to" text) order by x.id`;
    expect(converted.map((r) => r.cents)).toEqual(cases.map((c) => String(convert(c, c.to))));
  });

  test("refuses what doesn't belong together, whoever sends it", async () => {
    const { group, Anna, Ben, add, dinner } = await trip();
    const id = await add(dinner());
    const before = await groupRows(group.id);
    const save = (changes: { amount?: number; original?: object | null; payer?: object; share?: object; split?: string; bill?: object | null } = {}) => {
      const { amount = 200, split = "exact", bill = null } = changes;
      const original = changes.original === null ? null : { currency: "THB", to: "INR", amount: 100, rate: "2", rate_date: null, ...changes.original };
      return refusal(
        sql.begin(async (tx) => {
          await tx`select save_expense(${group.id}, null, 'expense', 'Tea', ${amount}::bigint, ${JSON.stringify([{ member_id: Anna, paid_cents: amount, original_amount: 100, ...changes.payer }])}::text::jsonb,
            'food', ${split}, '2026-01-01', null, ${JSON.stringify([{ member_id: Ben, share_cents: amount, original_amount: 100, ...changes.share }])}::text::jsonb,
            p_bill => ${bill && JSON.stringify(bill)}::text::jsonb, p_original => ${original && JSON.stringify(original)}::text::jsonb)`;
          throw new Error("saved");
        }),
      );
    };
    expect(await save()).toBe("saved");
    expect(await save({ original: null })).toBe("saved");
    expect(await save({ amount: 201 })).toContain("is not what the original one");
    expect(await save({ original: { rate: "2.01" } })).toContain("is not what the original one");
    expect(await save({ original: { rate: null } })).toContain("expenses_original_check");
    expect(await save({ original: { currency: null } })).toContain("expenses_original_check");
    expect(await save({ original: { rate: "NaN" } })).toContain("is not what the original one");
    expect(await save({ original: { rate: "0" } })).toContain("is not what the original one");
    expect(await save({ original: { rate: "2.000000000000001" } })).toContain("expenses_rate_check");
    expect(await save({ original: { currency: "thb" } })).toContain("expenses_original_currency_check");
    expect(await save({ original: { currency: "INR" } })).toContain("nothing to convert");
    expect(await save({ original: { to: "EUR" } })).toContain("The group's currency is not EUR any more");
    for (const part of [{ original_amount: 99 }, { original_amount: null }]) {
      expect(await save({ payer: part })).toContain("do not fit");
      expect(await save({ share: part })).toContain("do not fit");
    }
    const bill = (item: object, extra: object = {}) => ({
      items: [{ name: "Tea", amount_cents: 200, original_amount: 100, member_ids: [Ben], ...item }],
      ...{ tax_cents: 0, tip_cents: 0, discount_cents: 0, original_tax_amount: 0, original_tip_amount: 0, original_discount_amount: 0, ...extra },
    });
    expect(await save({ split: "itemized", bill: bill({}) })).toBe("saved");
    expect(await save({ split: "itemized", bill: bill({ original_amount: 90 }) })).toContain("do not fit");
    expect(await save({ split: "itemized", bill: bill({}, { original_tax_amount: null }) })).toContain("expenses_original_check");
    // It adds up in both, but the tax isn't what it was converted to.
    expect(await save({ split: "itemized", bill: bill({ amount_cents: 150 }, { tax_cents: 50 }) })).toContain("do not fit");
    // Nor any other way than through that function.
    for (const statement of [
      sql`update expenses set amount_cents = amount_cents + 1 where id = ${id}`,
      sql`update expenses set rate = 3 where id = ${id}`,
      sql`update expenses set original_amount = 1 where id = ${id}`,
      sql`update expenses set rate = null where id = ${id}`,
      sql`update expenses set original_currency = null, original_amount = null, rate = null where id = ${id}`,
      sql`update groups set currency = 'EUR' where id = ${group.id}`,
    ])
      expect(await refusal(statement)).not.toBeNull();
    expect(await groupRows(group.id)).toEqual(before);
  });

  test("lets go of what was paid when the version before this one saves the expense", async () => {
    const { group, Anna, Ben, add, get, dinner } = await trip();
    const id = await add(dinner());
    // It sends everything it knows, by name, and has never heard of p_original.
    await sql`select save_expense(p_group_id => ${group.id}, p_id => ${id}, p_kind => 'expense', p_description => 'Lunch', p_amount_cents => 272746,
      p_payers => ${JSON.stringify([{ member_id: Anna, paid_cents: 272_746 }])}::text::jsonb, p_category => 'food', p_split_type => 'exact', p_expense_date => '2026-01-01', p_notes => null,
      p_splits => ${JSON.stringify([{ member_id: Ben, share_cents: 272_746, input_value: 2727.46 }])}::text::jsonb, p_activity_kind => 'expense_updated', p_activity_message => 'x',
      p_actor_name => 'Anna', p_activity_amount_cents => 272746, p_bill => null)`;
    const saved = await get(id);
    expect(saved).toMatchObject({ description: "Lunch", amount_cents: 272_746, payers: [{ member_id: Anna, paid_cents: 272_746 }] });
    expect(saved).not.toHaveProperty("original");
    expect(saved.payers[0]).not.toHaveProperty("original_amount");
  });
});

describe("looking up a rate", () => {
  test("gives what the service says about that day, and only asks it once", async () => {
    const { anna, group } = await trip();
    await setRate("THB", "INR", "2026-01-11", { rate: 2.7261, date: "2026-01-09" });
    const ask = () => anna.send("GET", group.path("/rate?currency=THB&date=2026-01-11"));
    expect(await ask()).toMatchObject({ status: 200, data: { rate: "2.7261", date: "2026-01-09" } });
    expect((await ask()).data).toEqual({ rate: "2.7261", date: "2026-01-09" });
    expect(await timesAsked("THB", "INR", "2026-01-11")).toBe(1);
  });

  test("goes out 100 times a day for each account, however many it asks for at once", async () => {
    const [{ anna, group }, other] = await Promise.all([trip(), trip()]);
    const day = (n: number) => new Date(Date.UTC(2010, 0, 1 + n)).toISOString().slice(0, 10);
    const ask = (n: number, by = anna, of = group) => by.send("GET", of.path(`/rate?currency=THB&date=${day(n)}`));
    expect((await ask(0)).status).toBe(200);
    await sql`update rate_lookups set count = 90 where user_id = ${await userId(anna.email)}`;
    const replies = await Promise.all(Array.from({ length: 20 }, (_, n) => ask(1 + n)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(10);
    const refused = replies.flatMap((r, n) => (r.status === 200 ? [] : [{ n: 1 + n, status: r.status, error: r.data.error }]));
    for (const { n, status, error } of refused) {
      expect([status, error]).toEqual([429, "You've looked up 100 exchange rates today, which is the most there can be. You can type it."]);
      expect(await timesAsked("THB", "INR", day(n))).toBe(0);
    }
    // What's known already doesn't count, and others still have theirs.
    expect((await ask(0)).status).toBe(200);
    expect((await ask(refused[0].n, other.anna, other.group)).status).toBe(200);
    expect((await ask(-4000)).data.error).toBe("Exchange rates from before 2000 aren't looked up. You can type it.");
  });

  test("says so if there's none, and doesn't pass on anything odd", async () => {
    const { anna, group } = await trip();
    const ask = (query: string) => anna.send("GET", group.path(`/rate?${query}`));
    await setRate("THB", "INR", "2026-01-12", { status: 500, body: "Private words" }, { body: '{"rate":"<b>"}' }, { rate: 2.5 });
    for (let i = 0; i < 2; i++)
      expect(await ask("currency=THB&date=2026-01-12")).toMatchObject({ status: 503, data: { error: "The exchange rate couldn't be looked up right now. You can type it." } });
    expect((await ask("currency=THB&date=2026-01-12")).data.rate).toBe("2.5");
    // The stand-in doesn't know that one.
    expect(await ask("currency=LAK&date=2026-01-12")).toMatchObject({ status: 404, data: { error: expect.stringContaining("no exchange rate for LAK") } });
    for (const query of ["", "currency=INR&date=2026-01-12", "currency=XXX&date=2026-01-12", "currency=THB", "currency=THB&date=2026-02-30", "currency=../x&date=2026-01-12"])
      expect((await ask(query)).status, query).toBe(400);
  });
});
