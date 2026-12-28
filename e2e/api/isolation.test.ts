import { describe, expect, test } from "bun:test";
import { Client } from "../support/client";
import { groupRows, userId } from "../support/database";
import { expense, type Group, itemized, NO_SUCH_ID, newGroup, newUser, paidIn, payment, schedule, type User } from "../support/fixtures";
import { PNG } from "../support/images";

const photo = () => new Blob([PNG], { type: "image/png" });

/** Mallory has a group of her own and tries to get at Olivia's. */
async function twoGroups() {
  const [mallory, olivia] = await Promise.all([newUser("Mallory"), newUser("Olivia")]);
  const [own, target] = await Promise.all([newGroup(mallory, { name: "Own", people: ["Mike"] }), newGroup(olivia, { name: "Target", people: ["Oscar", "Spare"] })]);
  const expenseId = await target.addExpense({ paidBy: target.people.Olivia, among: [target.people.Olivia, target.people.Oscar] });
  const paymentId = await target.addPayment(target.people.Oscar, target.people.Olivia, 100);
  const categoryId: string = (await olivia.must("POST", target.path("/categories"), { label: "Theirs" })).id;
  await olivia.must("DELETE", target.path(`/expenses/${await target.addExpense({ paidBy: target.people.Olivia, among: [target.people.Oscar] })}`));
  const deletionId = (await target.state()).activity[0].id;
  const commentId: string = (await olivia.must("POST", target.path(`/expenses/${expenseId}/comments`), { body: "Their comment" })).id;
  const photoId = crypto.randomUUID();
  await olivia.must("PUT", target.path(`/expenses/${expenseId}/photos/${photoId}`), photo());
  const scheduleId = await target.addSchedule({ paidBy: target.people.Olivia, among: [target.people.Oscar] });
  const itemizedId = await target.addItemized({ paidBy: target.people.Olivia, items: [["Soup", 700, [target.people.Olivia, target.people.Oscar]]], tip: 70 });
  const [{ id: itemId }] = (await olivia.must("GET", target.path(`/expenses/${itemizedId}/bill`))).items;
  await olivia.must("POST", target.path(`/expenses/${itemizedId}/link`), {});
  return { mallory, olivia, own, target, expenseId, paymentId, categoryId, deletionId, commentId, photoId, scheduleId, itemizedId, itemId };
}
const SPLITWISE = "Date,Description,Category,Cost,Currency,A,B\n2026-07-04,Imported,General,20.00,USD,10.00,-10.00\n";
type World = Awaited<ReturnType<typeof twoGroups>>;
type Request = [method: string, path: string, body?: unknown];

const expectSignedOut = async (group: Group, [method, path, body]: Request) => expect((await new Client().send(method, group.path(path), body)).status).toBe(401);

/** Every route of a group, called the way one of its members would. */
const ROUTES: [name: string, (w: World) => Request][] = [
  ["read the group", () => ["GET", "/state"]],
  ["export the ledger", () => ["GET", "/export"]],
  ["add an expense", ({ target: { people: p } }) => ["POST", "/expenses", expense({ paidBy: p.Olivia, among: [p.Oscar] })]],
  [
    "add an expense that waited",
    ({ target: { people: p } }) => [
      "POST",
      "/expenses",
      { ...expense({ paidBy: p.Olivia, among: [p.Oscar] }), sent: { id: NO_SUCH_ID, account: "x", currency: "USD", waited: true } },
    ],
  ],
  ["edit an expense", ({ target: { people: p }, expenseId }) => ["PUT", `/expenses/${expenseId}`, expense({ paidBy: p.Olivia, among: [p.Olivia] })]],
  ["delete an expense", ({ expenseId }) => ["DELETE", `/expenses/${expenseId}`]],
  ["read comments", ({ expenseId }) => ["GET", `/expenses/${expenseId}/comments`]],
  ["add a comment", ({ expenseId }) => ["POST", `/expenses/${expenseId}/comments`, { body: "Changed" }]],
  ["delete a comment", ({ expenseId, commentId }) => ["DELETE", `/expenses/${expenseId}/comments/${commentId}`]],
  ["read the items", ({ itemizedId }) => ["GET", `/expenses/${itemizedId}/bill`]],
  ["look up an exchange rate", () => ["GET", "/rate?currency=THB&date=2026-01-05"]],
  ["add an expense in another currency", ({ target: { people: p } }) => ["POST", "/expenses", paidIn("THB", "2", expense({ paidBy: p.Olivia, among: [p.Oscar] }), { to: "USD" })]],
  ["add an expense by item", ({ target: { people: p } }) => ["POST", "/expenses", itemized({ paidBy: p.Olivia, items: [["Tea", 100, [p.Oscar]]] })]],
  ["edit an expense by item", ({ target: { people: p }, itemizedId }) => ["PUT", `/expenses/${itemizedId}`, itemized({ paidBy: p.Olivia, items: [["Tea", 100, [p.Oscar]]] })]],
  ["see the link for picking", ({ itemizedId }) => ["GET", `/expenses/${itemizedId}/link`]],
  ["make a link for picking", ({ itemizedId }) => ["POST", `/expenses/${itemizedId}/link`, { replace: true }]],
  ["turn off the link for picking", ({ itemizedId }) => ["DELETE", `/expenses/${itemizedId}/link`]],
  ["see a photo", ({ expenseId, photoId }) => ["GET", `/expenses/${expenseId}/photos/${photoId}`]],
  ["add a photo", ({ expenseId }) => ["PUT", `/expenses/${expenseId}/photos/${NO_SUCH_ID}`, photo()]],
  ["remove a photo", ({ expenseId, photoId }) => ["DELETE", `/expenses/${expenseId}/photos/${photoId}`]],
  ["scan a photo", () => ["POST", "/scan", photo()]],
  ["scan a photo that's there", ({ expenseId, photoId }) => ["POST", "/scan", { expense_id: expenseId, photo_id: photoId }]],
  ["add a payment", ({ target: { people: p } }) => ["POST", "/payments", payment(p.Oscar, p.Olivia)]],
  ["add a payment for an expense", ({ target: { people: p }, expenseId }) => ["POST", "/payments", payment(p.Oscar, p.Olivia, 100, { [expenseId]: 100 })]],
  ["say what a payment is for", ({ target: { people: p }, expenseId, paymentId }) => ["PATCH", `/payments/${paymentId}`, payment(p.Oscar, p.Olivia, 100, { [expenseId]: 100 })]],
  ["edit a payment", ({ target: { people: p }, paymentId }) => ["PATCH", `/payments/${paymentId}`, payment(p.Olivia, p.Oscar, 1)]],
  ["delete a payment", ({ paymentId }) => ["DELETE", `/payments/${paymentId}`]],
  ["add a repeating expense", ({ target: { people: p } }) => ["POST", "/schedules", schedule({ paidBy: p.Olivia, among: [p.Oscar] })]],
  ["change a repeating expense", ({ target: { people: p }, scheduleId }) => ["PUT", `/schedules/${scheduleId}`, schedule({ paidBy: p.Olivia, among: [p.Olivia] })]],
  ["stop a repeating expense", ({ scheduleId }) => ["DELETE", `/schedules/${scheduleId}`]],
  ["look at a file to import", () => ["POST", "/import/preview", { csv: SPLITWISE }]],
  ["import a file", ({ target: { people: p } }) => ["POST", "/import", { csv: SPLITWISE, people: [{ member_id: p.Olivia }, { member_id: p.Oscar }] }]],
  ["remind someone", ({ target: { people: p } }) => ["POST", "/reminders", { member_id: p.Oscar }]],
  ["turn off notifications", () => ["PATCH", "/notifications", { on: false }]],
  ["list what was deleted", () => ["GET", "/deleted"]],
  ["restore an expense", ({ deletionId }) => ["POST", `/activity/${deletionId}/restore`]],
  ["add a person", () => ["POST", "/members", { name: "Mallory" }]],
  ["rename a person", ({ target }) => ["PATCH", `/members/${target.people.Oscar}`, { name: "Changed" }]],
  ["archive a person", ({ target }) => ["PATCH", `/members/${target.people.Spare}`, { archived: true }]],
  ["delete a person", ({ target }) => ["DELETE", `/members/${target.people.Spare}`]],
  ["see where someone gets paid", ({ target }) => ["GET", `/members/${target.people.Olivia}/upi`]],
  ["add a category", () => ["POST", "/categories", { label: "Changed" }]],
  ["rename a category", () => ["PATCH", "/categories/food", { label: "Changed" }]],
  ["remove a category", () => ["DELETE", "/categories/food"]],
  ["change the settings", () => ["PATCH", "/settings", { group_name: "Changed" }]],
  ["set the default split", ({ target: { people: p } }) => ["PATCH", "/settings", { default_split: { split_type: "equal", entries: [{ member_id: p.Oscar }] } }]],
  ["read the invite code", () => ["GET", "/invite"]],
  ["replace the invite code", () => ["POST", "/invite", {}]],
];

/** The answer has to match, to the byte, the one for a group that was never there and for something that isn't an id. */
async function expectNoSuchGroup(user: User, group: Group, [method, path, body]: Request) {
  const reply = await user.send(method, group.path(path), body);
  expect(reply.status).toBe(404);
  for (const id of [NO_SUCH_ID, "nonsense"]) {
    const missing = await user.send(method, `/api/groups/${id}${path}`, body);
    expect({ status: missing.status, text: missing.text }).toEqual({ status: 404, text: reply.text });
  }
}

describe("someone else's group", () => {
  test.each(ROUTES)("can't %s, and it looks like the group doesn't exist", async (_name, request) => {
    const world = await twoGroups();
    const { mallory, target } = world;
    const before = await groupRows(target.id);
    await expectNoSuchGroup(mallory, target, request(world));
    await expectSignedOut(target, request(world));
    expect(await groupRows(target.id)).toEqual(before);
  });

  test("isn't in the group list", async () => {
    const { mallory, own } = await twoGroups();
    const { groups } = await mallory.must("GET", "/api/groups");
    expect(groups.map((g: { id: string }) => g.id)).toEqual([own.id]);
  });
});

describe("a group I was archived in", () => {
  test.each(ROUTES)("can't %s, and it looks like the group doesn't exist", async (_name, request) => {
    const world = await twoGroups();
    const { mallory, olivia, target } = world;
    await mallory.must("POST", "/api/join", { code: await target.inviteCode(), name: "Former" });
    const { viewer } = await target.state(mallory);
    await olivia.must("PATCH", target.path(`/members/${viewer.member_id}`), { archived: true });

    const before = await groupRows(target.id);
    await expectNoSuchGroup(mallory, target, request(world));
    expect(await groupRows(target.id)).toEqual(before);
  });
});

describe("someone else's ids, sent through my own group", () => {
  /** What Mallory sends to her own group, and the answer she should get. */
  const ATTEMPTS: [name: string, status: number, (w: World, ownExpense: string, ownPayment: string) => Request][] = [
    ["edit their expense", 404, ({ own: { people: p }, expenseId }) => ["PUT", `/expenses/${expenseId}`, expense({ paidBy: p.Mallory, among: [p.Mallory] })]],
    ["delete their expense", 404, ({ expenseId }) => ["DELETE", `/expenses/${expenseId}`]],
    ["edit their payment", 404, ({ own: { people: p }, paymentId }) => ["PATCH", `/payments/${paymentId}`, payment(p.Mallory, p.Mike)]],
    ["delete their payment", 404, ({ paymentId }) => ["DELETE", `/payments/${paymentId}`]],
    ["restore their expense", 404, ({ deletionId }) => ["POST", `/activity/${deletionId}/restore`]],
    ["read their comments", 404, ({ expenseId }) => ["GET", `/expenses/${expenseId}/comments`]],
    ["comment on their expense", 404, ({ expenseId }) => ["POST", `/expenses/${expenseId}/comments`, { body: "Hello" }]],
    ["delete their comment", 404, ({ expenseId, commentId }) => ["DELETE", `/expenses/${expenseId}/comments/${commentId}`]],
    ["delete their comment through my expense", 404, ({ commentId }, id) => ["DELETE", `/expenses/${id}/comments/${commentId}`]],
    ["see their link for picking", 404, ({ itemizedId }) => ["GET", `/expenses/${itemizedId}/link`]],
    ["replace their link for picking", 404, ({ itemizedId }) => ["POST", `/expenses/${itemizedId}/link`, { replace: true }]],
    ["turn off their link for picking", 404, ({ itemizedId }) => ["DELETE", `/expenses/${itemizedId}/link`]],
    ["read their items", 404, ({ itemizedId }) => ["GET", `/expenses/${itemizedId}/bill`]],
    [
      "edit their expense by item",
      404,
      ({ own: { people: p }, itemizedId }) => ["PUT", `/expenses/${itemizedId}`, itemized({ paidBy: p.Mallory, items: [["Tea", 100, [p.Mike]]] })],
    ],
    [
      "put them on an item",
      400,
      ({ own: { people: p }, target }) => ["POST", "/expenses", itemized({ paidBy: p.Mallory, items: [["Tea", 100, [p.Mallory, target.people.Oscar]]] })],
    ],
    [
      "put them on an item of my expense",
      400,
      ({ own: { people: p }, target }, id) => ["PUT", `/expenses/${id}`, itemized({ paidBy: p.Mallory, items: [["Tea", 100, [target.people.Oscar]]] })],
    ],
    ["see their photo", 404, ({ expenseId, photoId }) => ["GET", `/expenses/${expenseId}/photos/${photoId}`]],
    ["see their photo through my expense", 404, ({ photoId }, id) => ["GET", `/expenses/${id}/photos/${photoId}`]],
    ["add a photo to their expense", 404, ({ expenseId }) => ["PUT", `/expenses/${expenseId}/photos/${NO_SUCH_ID}`, photo()]],
    ["remove their photo", 404, ({ expenseId, photoId }) => ["DELETE", `/expenses/${expenseId}/photos/${photoId}`]],
    ["remove their photo through my expense", 404, ({ photoId }, id) => ["DELETE", `/expenses/${id}/photos/${photoId}`]],
    ["change their repeating expense", 404, ({ own: { people: p }, scheduleId }) => ["PUT", `/schedules/${scheduleId}`, schedule({ paidBy: p.Mallory, among: [p.Mallory] })]],
    ["stop their repeating expense", 404, ({ scheduleId }) => ["DELETE", `/schedules/${scheduleId}`]],
    ["repeat an expense they pay", 400, ({ own, target }) => ["POST", "/schedules", schedule({ paidBy: target.people.Olivia, among: [own.people.Mallory] })]],
    ["repeat an expense they share", 400, ({ own, target }) => ["POST", "/schedules", schedule({ paidBy: own.people.Mallory, among: [own.people.Mallory, target.people.Oscar] })]],
    ["import a file for them", 400, ({ own, target }) => ["POST", "/import", { csv: SPLITWISE, people: [{ member_id: own.people.Mallory }, { member_id: target.people.Oscar }] }]],
    ["remind their person", 404, ({ target }) => ["POST", "/reminders", { member_id: target.people.Oscar }]],
    ["rename their person", 404, ({ target }) => ["PATCH", `/members/${target.people.Oscar}`, { name: "Changed" }]],
    ["archive their person", 404, ({ target }) => ["PATCH", `/members/${target.people.Spare}`, { archived: true }]],
    ["see where their person gets paid", 404, ({ target }) => ["GET", `/members/${target.people.Olivia}/upi`]],
    ["delete their person", 404, ({ target }) => ["DELETE", `/members/${target.people.Spare}`]],
    [
      "put them in my default split",
      400,
      ({ own, target }) => ["PATCH", "/settings", { default_split: { split_type: "equal", entries: [{ member_id: own.people.Mallory }, { member_id: target.people.Olivia }] } }],
    ],
    ["rename their category", 404, ({ categoryId }) => ["PATCH", `/categories/${categoryId}`, { label: "Changed" }]],
    ["remove their category", 404, ({ categoryId }) => ["DELETE", `/categories/${categoryId}`]],
    ["add an expense they paid", 400, ({ own, target }) => ["POST", "/expenses", expense({ paidBy: target.people.Olivia, among: [own.people.Mallory] })]],
    [
      "add an expense they paid part of",
      400,
      ({ own, target }) => ["POST", "/expenses", expense({ paidBy: { [own.people.Mallory]: 999, [target.people.Olivia]: 1 }, among: [own.people.Mallory] })],
    ],
    ["record money back they received", 400, ({ own, target }) => ["POST", "/expenses", expense({ kind: "income", paidBy: target.people.Olivia, among: [own.people.Mallory] })]],
    ["add an expense they share", 400, ({ own, target }) => ["POST", "/expenses", expense({ paidBy: own.people.Mallory, among: [own.people.Mallory, target.people.Olivia] })]],
    ["make them the payer of my expense", 400, ({ own, target }, id) => ["PUT", `/expenses/${id}`, expense({ paidBy: target.people.Olivia, among: [own.people.Mallory] })]],
    [
      "make them pay part of my expense",
      400,
      ({ own, target }, id) => ["PUT", `/expenses/${id}`, expense({ paidBy: { [own.people.Mallory]: 1, [target.people.Oscar]: 999 }, among: [own.people.Mallory] })],
    ],
    ["add them to my expense", 400, ({ own, target }, id) => ["PUT", `/expenses/${id}`, expense({ paidBy: own.people.Mallory, among: [own.people.Mallory, target.people.Oscar] })]],
    ["record a payment to them", 400, ({ own, target }) => ["POST", "/payments", payment(own.people.Mallory, target.people.Olivia)]],
    ["record a payment from them", 400, ({ own, target }) => ["POST", "/payments", payment(target.people.Olivia, own.people.Mallory)]],
    ["record a payment between them", 400, ({ target }) => ["POST", "/payments", payment(target.people.Oscar, target.people.Olivia)]],
    ["record a payment for their expense", 400, ({ own: { people: p }, expenseId }) => ["POST", "/payments", payment(p.Mike, p.Mallory, 100, { [expenseId]: 100 })]],
    ["say my payment is for their expense", 400, ({ own: { people: p }, expenseId }, _, id) => ["PATCH", `/payments/${id}`, payment(p.Mallory, p.Mike, 100, { [expenseId]: 100 })]],
    ["say their payment is for my expense", 404, ({ own: { people: p }, paymentId }, id) => ["PATCH", `/payments/${paymentId}`, payment(p.Mike, p.Mallory, 100, { [id]: 100 })]],
    ["make my payment one to them", 400, ({ own, target }, _, id) => ["PATCH", `/payments/${id}`, payment(own.people.Mallory, target.people.Olivia)]],
    ["make my payment one from them", 400, ({ own, target }, _, id) => ["PATCH", `/payments/${id}`, payment(target.people.Olivia, own.people.Mallory)]],
  ];

  test.each(ATTEMPTS)("can't %s (%i)", async (_name, status, request) => {
    const world = await twoGroups();
    const { mallory, own, target } = world;
    const ownExpense = await own.addExpense({ paidBy: own.people.Mallory, among: [own.people.Mallory] });
    const ownPayment = await own.addPayment(own.people.Mallory, own.people.Mike, 100);
    const before = await Promise.all([groupRows(target.id), groupRows(own.id)]);

    const [method, path, body] = request(world, ownExpense, ownPayment);
    const reply = await mallory.send(method, own.path(path), body);

    expect(reply.status, reply.text).toBe(status);
    expect(await Promise.all([groupRows(target.id), groupRows(own.id)])).toEqual(before);
  });

  test("the id of their item is just a new item in mine", async () => {
    const { mallory, own, target, itemId } = await twoGroups();
    const before = await groupRows(target.id);
    const body = itemized({ paidBy: own.people.Mallory, items: [["Mine", 100, [own.people.Mike]]] });
    body.bill.items[0].id = itemId;
    const { id } = await mallory.must("POST", own.path("/expenses"), body);
    await mallory.must("PUT", own.path(`/expenses/${id}`), body);
    const { items } = await mallory.must("GET", own.path(`/expenses/${id}/bill`));
    expect(items).toMatchObject([{ name: "Mine", member_ids: [own.people.Mike] }]);
    expect(items[0].id).not.toBe(itemId);
    expect(await groupRows(target.id)).toEqual(before);
  });

  test("a group id in the body is ignored", async () => {
    const { mallory, own, target } = await twoGroups();
    const before = await groupRows(target.id);
    const body = { ...expense({ paidBy: own.people.Mallory, among: [own.people.Mallory] }), group_id: target.id, p_group_id: target.id };
    const { id } = await mallory.must("POST", own.path("/expenses"), body);
    expect((await own.state()).expenses.map((e) => e.id)).toEqual([id]);
    expect(await groupRows(target.id)).toEqual(before);
  });
});

describe("what the browser is sent", () => {
  test("one group's data has nothing from another", async () => {
    const { mallory, own, target, expenseId, paymentId, categoryId, commentId, photoId, scheduleId, itemizedId, itemId } = await twoGroups();
    const { text } = await mallory.send("GET", own.path("/state"));
    for (const id of [target.id, expenseId, paymentId, categoryId, commentId, photoId, scheduleId, itemizedId, itemId, ...Object.values(target.people)])
      expect(text).not.toContain(id);
  });

  test("never an account id", async () => {
    const olivia = await newUser("Olivia");
    const group = await newGroup(olivia, { people: ["Pat"] });
    const pat = await newUser("Pat");
    const code = await group.inviteCode();
    const check = (user: User) => user.send("POST", "/api/join/check", { code });

    const replies = [await check(pat)];
    await group.join(pat, "Pat");
    replies.push(
      await check(pat),
      await pat.send("GET", group.path("/state")),
      await pat.send("GET", "/api/groups"),
      await olivia.send("POST", group.path("/members"), { name: "New" }),
    );
    const ids = await Promise.all([userId(olivia.email), userId(pat.email)]);
    for (const { status, text } of replies) {
      expect(status).toBe(200);
      for (const secret of [...ids, "auth_user_id"]) expect(text).not.toContain(secret);
    }
  });

  test.each(["/api/state", "/api/expenses", "/api/payments", "/api/members", "/api/settings"])("the single-group route %s is gone", async (path) => {
    expect((await new Client().send("GET", path)).status).toBe(404);
  });
});
