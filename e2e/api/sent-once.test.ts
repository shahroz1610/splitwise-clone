import { describe, expect, test } from "bun:test";
import { groupRows, sql } from "../support/database";
import { expense, type Group, newGroup, newUser, paidIn, type User } from "../support/fixtures";
import { Device } from "../support/push";

async function flat() {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Flat", people: ["Ben", "Cleo"] });
  await group.join(ben, "Ben");
  return { anna, ben, group, p: group.people, account: await accountOf(anna) };
}
const accountOf = async (user: User): Promise<string> => (await user.must("GET", "/api/groups")).viewer.account;

/** As the app sends a new expense, right away or, with `waited`, after it was kept for a while. */
const as = (id: string, account: string, body: object, { waited = false, currency = "USD" } = {}) => ({ ...body, sent: { id, account, currency, waited } });
const send = (user: User, group: Group, body: object) => user.send("POST", group.path("/expenses"), body);
const uuid = () => crypto.randomUUID();

describe("an expense that's sent again", () => {
  test("is saved once, with one entry in the activity and one notification, and answered like the first time", async () => {
    const { anna, ben, group, p, account } = await flat();
    const device = new Device();
    await ben.must("PUT", "/api/push", { subscription: device.subscription, hide_details: false });
    const [id, dinner] = [uuid(), expense({ paidBy: p.Anna, among: [p.Ben] })];
    const first = await send(anna, group, as(id, account, dinner));
    expect(first.status).toBe(200);
    // The same however it's written, and whether or not it waited in between.
    const { kind, ...rest } = dinner;
    for (const again of [as(id, account, dinner), as(id, account, dinner, { waited: true }), as(id, account, { ...rest, kind })])
      expect(await send(anna, group, again)).toMatchObject({ status: 200, data: first.data });

    const { expenses, activity } = await group.state();
    expect(expenses.map((e) => e.id)).toEqual([first.data.id]);
    expect(activity.filter((a) => a.kind === "expense_added")).toHaveLength(1);
    await device.messages();
    await Bun.sleep(300);
    expect(await device.received()).toHaveLength(1);
  });

  test("is saved once when it comes many times at the same moment", async () => {
    const { anna, group, p, account } = await flat();
    const body = as(uuid(), account, expense({ paidBy: p.Anna, among: [p.Ben] }));
    const replies = await Promise.all(Array.from({ length: 8 }, () => send(anna, group, body)));
    expect(new Set(replies.map((r) => `${r.status} ${r.text}`)).size).toBe(1);
    expect(replies[0].status).toBe(200);
    expect((await group.state()).expenses).toHaveLength(1);
  });

  test("with something else in it changes nothing, and says which one is there", async () => {
    const { anna, group, p, account } = await flat();
    const id = uuid();
    const first = await send(anna, group, as(id, account, expense({ paidBy: p.Anna, among: [p.Ben] })));
    const before = await groupRows(group.id);
    const other = await send(anna, group, as(id, account, expense({ paidBy: p.Anna, among: [p.Ben], cents: 999 })));
    expect(other).toMatchObject({ status: 409, data: { code: "already_added", id: first.data.id, seen: (await group.state()).expenses[0].updated_at } });
    expect(await groupRows(group.id)).toEqual(before);
    // Two versions at the same moment: one is saved, and the other hears about it.
    const twice = uuid();
    const statuses = await Promise.all([100, 200].map(async (cents) => (await send(anna, group, as(twice, account, expense({ paidBy: p.Anna, among: [p.Ben], cents })))).status));
    expect(statuses.toSorted()).toEqual([200, 409]);
  });

  test("after it was changed or deleted isn't added again", async () => {
    const { anna, group, p, account } = await flat();
    const [id, dinner] = [uuid(), expense({ paidBy: p.Anna, among: [p.Ben] })];
    const { data } = await send(anna, group, as(id, account, dinner));
    await anna.must("PUT", group.path(`/expenses/${data.id}`), { ...dinner, description: "Changed" });
    expect(await send(anna, group, as(id, account, dinner))).toMatchObject({ status: 200, data });
    expect((await group.state()).expenses.map((e) => e.description)).toEqual(["Changed"]);

    await anna.must("DELETE", group.path(`/expenses/${data.id}`));
    expect(await send(anna, group, as(id, account, dinner))).toMatchObject({ status: 200, data });
    expect(await send(anna, group, as(id, account, { ...dinner, description: "Else" }))).toMatchObject({ status: 409, data: { code: "already_added", id: null } });
    expect((await group.state()).expenses).toEqual([]);
  });

  test("is answered like the first time even if it couldn't be saved any more", async () => {
    const { anna, group, p, account } = await flat();
    const dinner = expense({ paidBy: p.Anna, among: [p.Cleo] });
    const body = as(uuid(), account, dinner, { waited: true });
    const { data } = await send(anna, group, body);
    // Only someone who's settled up can leave.
    await group.addPayment(p.Cleo, p.Anna, 1000);
    await anna.must("PATCH", group.path(`/members/${p.Cleo}`), { archived: true });
    await anna.must("DELETE", group.path("/categories/food"));
    await anna.must("PATCH", group.path("/settings"), { currency: "EUR" });
    expect(await send(anna, group, body)).toMatchObject({ status: 200, data });
    // Another one like it isn't there yet, so it's refused.
    expect((await send(anna, group, { ...body, sent: { ...body.sent, id: uuid() } })).status).toBe(409);
  });
});

describe("the id", () => {
  test("is nothing to another group, where the same one is another expense", async () => {
    const { anna, group, account } = await flat();
    const other = await newGroup(anna, { name: "Other", people: ["Ben"] });
    const id = uuid();
    for (const g of [group, other]) expect((await send(anna, g, as(id, account, expense({ paidBy: g.people.Anna, among: [g.people.Ben] })))).status).toBe(200);
    for (const g of [group, other]) expect((await g.state()).expenses).toHaveLength(1);
  });

  test("of someone else's expense doesn't pass theirs off as mine", async () => {
    const { anna, ben, group, p, account } = await flat();
    const [id, dinner] = [uuid(), expense({ paidBy: p.Anna, among: [p.Ben] })];
    await send(anna, group, as(id, account, dinner));
    expect(await send(ben, group, as(id, await accountOf(ben), dinner))).toMatchObject({ status: 409, data: { code: "already_added" } });
    expect((await group.state()).expenses).toHaveLength(1);
  });

  test("with another account than the one that's signed in saves nothing", async () => {
    const { ben, group, p, account } = await flat();
    const reply = await send(ben, group, as(uuid(), account, expense({ paidBy: p.Anna, among: [p.Ben] }), { waited: true }));
    expect(reply).toMatchObject({ status: 409, data: { code: "other_account" } });
    expect((await group.state()).expenses).toEqual([]);
  });

  test.each([[{}], ["x"], [{ id: "x", account: "", currency: "USD", waited: false }], [{ id: "11111111-1111-4111-8111-111111111111", waited: false }]])(
    "has to be complete: %j",
    async (sent) => {
      const { anna, group, p } = await flat();
      expect((await send(anna, group, { ...expense({ paidBy: p.Anna, among: [p.Ben] }), sent })).status).toBe(400);
      expect((await group.state()).expenses).toEqual([]);
    },
  );

  test("isn't needed: the version before this one adds as before, each time", async () => {
    const { anna, group, p } = await flat();
    for (let i = 0; i < 2; i++) expect((await send(anna, group, expense({ paidBy: p.Anna, among: [p.Ben] }))).status).toBe(200);
    expect((await group.state()).expenses).toHaveLength(2);
    expect([...(await sql`select distinct sent_id, sent_contents from expenses where group_id = ${group.id}`)]).toEqual([{ sent_id: null, sent_contents: null }]);
  });
});

describe("one that waited", () => {
  test("keeps its day, which the activity and the notification say", async () => {
    const { anna, ben, group, p, account } = await flat();
    const device = new Device();
    await ben.must("PUT", "/api/push", { subscription: device.subscription, hide_details: false });
    await send(anna, group, as(uuid(), account, expense({ paidBy: p.Anna, among: [p.Ben] }), { waited: true }));
    const { expenses, activity } = await group.state();
    expect(expenses[0].expense_date).toBe("2026-06-01");
    expect(activity[0].message).toBe("Added “Dinner” — $10.00 paid by Anna, for Jun 1, 2026");
    expect((await device.messages())[0].body).toContain("Jun 1, 2026");
    await send(anna, group, as(uuid(), account, expense({ paidBy: p.Anna, among: [p.Ben] })));
    expect((await group.state()).activity[0].message).toBe("Added “Dinner” — $10.00 paid by Anna");
  });

  const CHANGES: [what: string, says: string, change: (group: Group) => Promise<unknown>][] = [
    ["someone on it left", "Cleo is no longer in the group.", (g) => g.owner.must("PATCH", g.path(`/members/${g.people.Cleo}`), { archived: true })],
    ["its category is gone", "The category was removed.", (g) => g.owner.must("DELETE", g.path("/categories/food"))],
  ];
  test.each(CHANGES)("is refused if %s, and saved once someone wants it like that", async (_what, says, change) => {
    const { anna, group, p, account } = await flat();
    await change(group);
    const [id, dinner] = [uuid(), expense({ paidBy: p.Anna, among: [p.Cleo] })];
    const refused = await send(anna, group, as(id, account, dinner, { waited: true }));
    expect(refused.status).toBe(409);
    expect(refused.data.error).toContain(says);
    expect((await group.state()).expenses).toEqual([]);
    expect((await send(anna, group, as(id, account, dinner))).status).toBe(200);
  });

  test("is refused if someone on it was deleted", async () => {
    const { anna, group, p, account } = await flat();
    await anna.must("DELETE", group.path(`/members/${p.Cleo}`));
    const refused = await send(anna, group, as(uuid(), account, expense({ paidBy: p.Anna, among: [p.Cleo] }), { waited: true }));
    expect(refused).toMatchObject({ status: 400, data: { error: "One of the selected people no longer exists." } });
  });

  test("looks like it's for a group that doesn't exist once its account was removed", async () => {
    const { anna, ben, group, p } = await flat();
    const account = await accountOf(ben);
    await anna.must("PATCH", group.path(`/members/${p.Ben}`), { archived: true });
    expect((await send(ben, group, as(uuid(), account, expense({ paidBy: p.Anna, among: [p.Anna] }), { waited: true }))).status).toBe(404);
  });
});

test("amounts that were entered before the group's currency changed aren't taken for the new one, whether it waited or not", async () => {
  const { anna, group, p, account } = await flat();
  await anna.must("PATCH", group.path("/settings"), { currency: "EUR" });
  const dinner = expense({ paidBy: p.Anna, among: [p.Ben] });
  for (const waited of [true, false])
    for (const body of [dinner, paidIn("THB", "2", dinner, { to: "USD" })])
      expect(await send(anna, group, as(uuid(), account, body, { waited }))).toMatchObject({ status: 409, data: { code: "currency_changed" } });
  expect((await group.state()).expenses).toEqual([]);
  expect((await send(anna, group, as(uuid(), account, dinner, { currency: "EUR" }))).status).toBe(200);
});
