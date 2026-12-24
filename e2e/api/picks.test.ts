import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../scripts/local-stack";
import type { PickLink, PickView } from "../../src/lib/types";
import { Client } from "../support/client";
import { groupRows, sql, untilWaitingFor, userId } from "../support/database";
import { expense, type Group, itemized, NO_SUCH_ID, newGroup, newUser } from "../support/fixtures";
import { Device } from "../support/push";

/** Someone without an account, who only has a link. */
const visitor = new Client();
const open = (token: unknown) => visitor.send("POST", "/api/picks/open", { token });
const ENDED = { error: "This link doesn't work any more. Ask whoever sent it to you for a new one." };

async function dinner(people = ["Ben", "Cleo", "Dan"]) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people });
  const { Anna, Ben, Cleo } = group.people;
  const body = () =>
    itemized({
      paidBy: Anna,
      items: [
        ["Pasta", 1200, [Anna]],
        ["Pizza", 1000, [Anna]],
        ["Wine", 1800, [Anna]],
      ],
      tax: 100,
      tip: 400,
      discount: 100,
    });
  const id: string = (await anna.must("POST", group.path("/expenses"), body())).id;
  const path = group.path(`/expenses/${id}`);
  const link = async (): Promise<PickLink | null> => (await anna.must("GET", `${path}/link`)).link;
  const make = async (replace = false): Promise<string> => (await anna.must("POST", `${path}/link`, { replace })).link.token;
  const token = await make();
  const view = async (of = token): Promise<PickView> => (await open(of)).data;
  const items = Object.fromEntries((await view()).bill.items.map((i) => [i.name, i.id]));
  /** Pick as someone whose page is up to date, unless it's said otherwise. */
  const pick = async (member_id: unknown, names: string[], changes: object = {}) => {
    const now = await view();
    const body = { token, member_id, item_ids: names.map((n) => items[n]), version: now?.version, seen: now?.picks[String(member_id)] ?? [], ...changes };
    return visitor.send("PUT", "/api/picks", body);
  };
  /** The same bill with these people on its items, as the form sends it. */
  const filled = async (on: Record<string, string[]>) => {
    const { bill, ...rest } = body();
    return { ...rest, bill: { ...bill, items: bill.items.map((i) => ({ ...i, id: items[i.name], member_ids: on[i.name] })) } };
  };
  return { anna, group, Anna, Ben, Cleo, Dan: group.people.Dan, id, path, body, link, make, token, view, items, pick, filled };
}

/** What a group has apart from links and picks. */
async function ledger(group: Group) {
  const { pick_links, picks, ...rest } = await groupRows(group.id);
  return rest;
}
const messages = async (group: Group) => (await group.state()).activity.map((a) => a.message);

describe("a link to pick items", () => {
  test("shows the bill, the group's name and who's in it, and nothing else", async () => {
    const { anna, group, id, path, token, items, Anna, Ben, Cleo, Dan, pick } = await dinner();
    await anna.must("POST", `${path}/comments`, { body: "Secret comment" });
    await group.addExpense({ paidBy: Anna, among: [Ben], description: "Other expense" });
    await anna.must("PUT", path, { ...(await dinnerNotes(anna, path, items, Anna)), notes: "Secret note" });
    expect((await pick(Ben, ["Wine", "Pizza"])).status).toBe(200);
    const reply = await open(token);
    expect(reply.status).toBe(200);
    expect(reply.data).toEqual({
      group_name: "Flat",
      expires_at: expect.any(String),
      bill: {
        description: "Dinner",
        expense_date: "2026-06-01",
        currency: "EUR",
        tax_cents: 100,
        tip_cents: 400,
        discount_cents: 100,
        items: [
          { id: items.Pasta, name: "Pasta", amount_cents: 1200 },
          { id: items.Pizza, name: "Pizza", amount_cents: 1000 },
          { id: items.Wine, name: "Wine", amount_cents: 1800 },
        ],
      },
      version: expect.stringMatching(/^[0-9a-f]{32}$/),
      people: [
        ["Anna", Anna],
        ["Ben", Ben],
        ["Cleo", Cleo],
        ["Dan", Dan],
      ].map(([name, member]) => ({ id: member, name, color: expect.any(String) })),
      picks: { [Ben]: [items.Pizza, items.Wine].sort() },
    });
    const days = (Date.parse(reply.data.expires_at) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);
    for (const secret of [anna.email, await userId(anna.email), group.id, id, await group.inviteCode(), "Secret", "Other", "linked", "avatar", token])
      expect(reply.text).not.toContain(secret);
    expect(reply.headers.get("cache-control")).toBe("no-store");
  });

  test("is made once, by whoever is first, and can be replaced without losing the picks, or turned off", async () => {
    const { anna, group, Ben, path, token, make, link, pick, view, items } = await dinner();
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    // Asking again gives the same one, also at the same moment.
    expect(await Promise.all([make(), make()])).toEqual([token, token]);
    await pick(Ben, ["Pasta"]);
    const second = await make(true);
    expect(second).not.toBe(token);
    expect((await open(token)).status).toBe(404);
    expect((await view(second)).picks).toEqual({ [Ben]: [items.Pasta] });
    await anna.must("DELETE", `${path}/link`);
    expect(await link()).toBeNull();
    expect((await open(second)).status).toBe(404);
    expect((await anna.send("DELETE", `${path}/link`)).status).toBe(404);
    // A new one starts from nothing.
    expect((await view(await make())).picks).toEqual({});
    expect((await messages(group)).slice(0, 4)).toEqual([
      "Made the link to pick items of “Dinner”",
      "Turned off the link to pick items of “Dinner”",
      "Replaced the link to pick items of “Dinner”",
      "Made the link to pick items of “Dinner”",
    ]);
  });

  test("is only for what's split by item", async () => {
    const { anna, group, Anna, Ben } = await dinner();
    const id = await group.addExpense({ paidBy: Anna, among: [Ben] });
    for (const path of [`/expenses/${id}/link`, `/expenses/${NO_SUCH_ID}/link`, "/expenses/zzz/link"]) {
      const before = await groupRows(group.id);
      expect((await anna.send("POST", group.path(path), {})).status).toBe(404);
      expect(await groupRows(group.id)).toEqual(before);
    }
  });
});

/** The bill as it is, to save it again with something else changed. */
async function dinnerNotes(anna: Client, path: string, items: Record<string, string>, on: string) {
  const { bill } = { bill: await anna.must("GET", `${path}/bill`) };
  const body = itemized({ paidBy: on, items: bill.items.map((i: { name: string; amount_cents: number }) => [i.name, i.amount_cents, [on]]), tax: 100, tip: 400, discount: 100 });
  body.bill.items = body.bill.items.map((i) => ({ ...i, id: items[i.name] }));
  return body;
}

describe("a link that ended", () => {
  const ENDINGS: [string, (d: Awaited<ReturnType<typeof dinner>>) => Promise<unknown>][] = [
    ["was turned off", ({ anna, path }) => anna.must("DELETE", `${path}/link`)],
    ["was replaced", ({ make }) => make(true)],
    ["has expired", ({ id }) => sql`update pick_links set expires_at = now() where expense_id = ${id}`],
    ["is about a deleted expense", ({ anna, path }) => anna.must("DELETE", path)],
    [
      "is about a restored expense",
      async ({ anna, group, path }) => {
        await anna.must("DELETE", path);
        await anna.must("POST", group.path(`/activity/${(await group.state()).activity[0].id}/restore`));
      },
    ],
    ["is about an expense that's split another way", ({ anna, path, Anna, Ben }) => anna.must("PUT", path, expense({ paidBy: Anna, among: [Anna, Ben], cents: 4400 }))],
    [
      "is about an expense that's split by item again",
      async ({ anna, path, Anna, Ben, body }) => {
        await anna.must("PUT", path, expense({ paidBy: Anna, among: [Anna, Ben], cents: 4400 }));
        await anna.must("PUT", path, body());
      },
    ],
    [
      "was used",
      async ({ anna, path, Anna, filled, link }) =>
        anna.must("PUT", path, { ...(await filled({ Pasta: [Anna], Pizza: [Anna], Wine: [Anna] })), picks: { version: (await link())!.picks_version } }),
    ],
  ];

  test.each(ENDINGS)("because it %s looks as if it had never been there, and takes no picks", async (_name, end) => {
    const d = await dinner();
    const { version } = await d.view();
    await d.pick(d.Ben, ["Pasta"]);
    await end(d);
    const before = await groupRows(d.group.id);
    const save = (token: unknown) => visitor.send("PUT", "/api/picks", { token, member_id: d.Cleo, item_ids: [d.items.Pasta], version, seen: [] });
    const never = "0".repeat(32);
    for (const reply of [await open(d.token), await open(never), await save(d.token), await save(never)]) {
      expect([reply.status, reply.data]).toEqual([404, ENDED]);
    }
    expect(await groupRows(d.group.id)).toEqual(before);
  });

  test("and a token that can't be one get the same answer", async () => {
    const { token } = await dinner();
    for (const bad of [undefined, null, 7, "", "zz", token.toUpperCase().replace(/^./, "A"), `${token}0`, token.slice(1), `${token}\u0000`, [token], { token }, "' or 1=1"]) {
      const reply = await open(bad);
      expect([reply.status, reply.data], JSON.stringify(bad)).toEqual([404, ENDED]);
    }
  });

  test("because it expired still has its picks for the group, and can be made again with them", async () => {
    const { group, Ben, id, pick, link, make, view, items, token } = await dinner();
    await pick(Ben, ["Pasta"]);
    await sql`update pick_links set expires_at = now() - interval '1 day' where expense_id = ${id}`;
    expect(await link()).toMatchObject({ expired: true, picks: { [Ben]: [items.Pasta] } });
    const next = await make();
    expect(next).not.toBe(token);
    expect(await view(next)).toMatchObject({ picks: { [Ben]: [items.Pasta] } });
    expect((await messages(group))[0]).toBe("Replaced the link to pick items of “Dinner”");
  });
});

describe("picking", () => {
  test("changes no expense, share or balance, however often, and isn't in the activity", async () => {
    const { anna, group, Anna, Ben, Cleo, pick, items, link } = await dinner();
    await group.addPayment(Ben, Anna, 700);
    const before = await ledger(group);
    const net = async () => (await anna.must("GET", "/api/groups")).groups[0].net_cents;
    const balance = await net();
    for (const [who, names] of [
      [Ben, ["Pasta", "Wine"]],
      [Cleo, ["Wine"]],
      [Anna, ["Pasta", "Pizza", "Wine"]],
      [Ben, ["Pizza"]],
      [Anna, []],
    ] as const) {
      expect((await pick(who, [...names])).status).toBe(200);
    }
    expect((await link())!.picks).toEqual({ [Ben]: [items.Pizza], [Cleo]: [items.Wine] });
    expect(await ledger(group)).toEqual(before);
    expect(await net()).toBe(balance);
  });

  test("for someone who has picks by now has to be done again, knowing that", async () => {
    const { Ben, pick, view, items, group } = await dinner();
    await pick(Ben, ["Pasta"]);
    const before = await groupRows(group.id);
    const reply = await pick(Ben, ["Wine"], { seen: [] });
    expect([reply.status, reply.data]).toEqual([409, { code: "taken", error: "Someone else just picked for the same person.", view: await view() }]);
    expect((await groupRows(group.id)).picks).toEqual(before.picks);
    expect((await pick(Ben, ["Wine"])).data.picks).toEqual({ [Ben]: [items.Wine] });
  });

  test("for the same person at the same time never mixes", async () => {
    const { Ben, Cleo, pick, view, items } = await dinner();
    const choices = [["Pasta"], ["Pizza", "Wine"], ["Wine"], ["Pasta", "Pizza"]];
    const replies = await Promise.all([...choices.map((names) => pick(Ben, names, { seen: [] })), pick(Cleo, ["Wine"])]);
    expect(replies.map((r) => r.status).toSorted()).toEqual([200, 200, 409, 409, 409]);
    const winner = choices[replies.findIndex((r) => r.status === 200)];
    expect((await view()).picks).toEqual({ [Ben]: winner.map((n) => items[n]).sort(), [Cleo]: [items.Wine] });
  });

  test("is refused for anyone or anything that isn't on it, and for what doesn't make sense", async () => {
    const d = await dinner();
    const other = await dinner();
    const { anna, group, Ben, Dan, pick, items, body } = d;
    // Another expense of the same group has a link as well.
    const id2 = (await anna.must("POST", group.path("/expenses"), body())).id;
    const token2: string = (await anna.must("POST", group.path(`/expenses/${id2}/link`), {})).link.token;
    const view2: PickView = (await open(token2)).data;
    await anna.must("PATCH", group.path(`/members/${Dan}`), { archived: true });
    const before = await Promise.all([ledger(group), ledger(other.group), d.view(), other.view(), open(token2).then((r) => r.data)]);
    const all = Object.values(items);
    for (const [status, changes] of [
      [409, { member_id: other.Ben }],
      [409, { member_id: NO_SUCH_ID }],
      [409, { member_id: Dan }],
      [409, { item_ids: [other.items.Pasta] }],
      [409, { item_ids: [items.Pasta, view2.bill.items[0].id] }],
      [409, { item_ids: [NO_SUCH_ID] }],
      [409, { version: other.id }],
      [409, { version: "" }],
      [400, { version: null }],
      [400, { member_id: null }],
      [400, { member_id: "Ben" }],
      [400, { member_id: [Ben] }],
      [400, { item_ids: undefined }],
      [400, { item_ids: "all" }],
      [400, { item_ids: ["x"] }],
      [400, { item_ids: [all[0], all[0]] }],
      [400, { item_ids: Array.from({ length: 101 }, () => crypto.randomUUID()) }],
      [400, { seen: null }],
      [404, { token: null }],
    ] as [number, object][]) {
      const reply = await pick(Ben, ["Pasta"], changes);
      expect([reply.status, JSON.stringify(changes).slice(0, 100)]).toEqual([status, JSON.stringify(changes).slice(0, 100)]);
    }
    expect(await Promise.all([ledger(group), ledger(other.group), d.view(), other.view(), open(token2).then((r) => r.data)])).toEqual(before);
    // The token says which expense and group it is, whatever else is sent.
    const more = { group_id: other.group.id, expense_id: other.id, description: "Changed", amount_cents: 1, p_token: other.token, people: [], bill: null };
    expect((await pick(Ben, ["Pasta"], more)).status).toBe(200);
    expect(await Promise.all([ledger(group), ledger(other.group), other.view()])).toEqual([before[0], before[1], before[3]]);
  });

  test("has a limit on how much is sent and how often, for each link", async () => {
    const { Ben, Cleo, pick, token, view, items, id } = await dinner();
    const other = await dinner();
    for (const path of ["/api/picks/open", "/api/picks"]) {
      const method = path.endsWith("open") ? "POST" : "PUT";
      expect((await visitor.send(method, path, { token, more: "x".repeat(16 * 1024) })).status).toBe(413);
      // As from a form on another site, which can't say it's JSON.
      expect((await visitor.send(method, path, new Blob([JSON.stringify({ token })], { type: "text/plain" }))).status).toBe(415);
      expect((await visitor.send(method, path, new Blob(["{"], { type: "application/json" }))).status).toBe(404);
      expect((await visitor.send(method, path, new Blob(["null"], { type: "application/json" }))).status).toBe(404);
    }
    const replies = await Promise.all(Array.from({ length: 40 }, (_, n) => pick(n % 2 ? Ben : Cleo, ["Pasta"], { seen: [] })));
    expect(replies.filter((r) => r.status === 429)).toHaveLength(10);
    expect(replies.find((r) => r.status === 429)!.data.error).toBe("Too much is being saved here at the moment. Try again in a minute.");
    expect((await view()).picks).toEqual({ [Ben]: [items.Pasta], [Cleo]: [items.Pasta] });
    // Looking still works, and so do others.
    expect((await other.pick(other.Ben, ["Wine"])).status).toBe(200);
    await sql`update pick_links set counted_since = counted_since - interval '1 minute' where expense_id = ${id}`;
    expect((await pick(Ben, [])).status).toBe(200);
  });
});

describe("when the bill changes while people pick", () => {
  test("items that go lose their picks, new ones appear, and old pages are told", async () => {
    const { anna, group, Anna, Ben, Cleo, path, pick, view, items, token } = await dinner();
    await pick(Ben, ["Pasta", "Pizza"]);
    const old = await view();
    const body = itemized({
      paidBy: Anna,
      items: [
        ["Pizza", 1000, [Anna]],
        ["Lobster", 5000, [Anna]],
        ["Wine", 1800, [Anna]],
      ],
    });
    body.bill.items = body.bill.items.map((i) => ({ ...i, id: { Pizza: items.Pizza, Lobster: items.Wine }[i.name] ?? null }));
    await anna.must("PUT", path, body);

    const now = await view();
    expect(now.bill.items).toEqual([
      { id: items.Pizza, name: "Pizza", amount_cents: 1000 },
      { id: items.Wine, name: "Lobster", amount_cents: 5000 },
      { id: expect.any(String), name: "Wine", amount_cents: 1800 },
    ]);
    expect(now.picks).toEqual({ [Ben]: [items.Pizza] });
    // On the old page this was the wine.
    const before = await ledger(group);
    const reply = await visitor.send("PUT", "/api/picks", { token, member_id: Cleo, item_ids: [items.Wine], version: old.version, seen: [] });
    expect([reply.status, reply.data]).toEqual([409, { code: "changed", error: "The bill or the group was changed in the meantime.", view: now }]);
    expect((await view()).picks).toEqual(now.picks);
    expect(await ledger(group)).toEqual(before);
  });

  test("anything on it counts, and what isn't on it doesn't", async () => {
    const { anna, group, Anna, Ben, path, view, items } = await dinner();
    const save = async (changes: object) => anna.must("PUT", path, { ...(await dinnerNotes(anna, path, items, Anna)), ...changes });
    const { version } = await view();
    await save({ notes: "x", category: "rent", payers: [{ member_id: Ben, paid_cents: 4400 }] });
    expect((await view()).version).toBe(version);
    const seen = new Set([version]);
    for (const change of [
      () => save({ description: "Lunch" }),
      () => save({ expense_date: "2026-06-02" }),
      () => anna.must("PATCH", group.path("/settings"), { currency: "USD" }),
    ]) {
      await change();
      seen.add((await view()).version);
    }
    expect(seen.size).toBe(4);
  });

  test("an edit and picks at the same moment go one after the other", async () => {
    const { Ben, id, pick, view } = await dinner();
    const old = await view();
    const waiting = await sql.begin(async (tx) => {
      await tx`update expenses set description = 'Changed' where id = ${id}`;
      const picking = pick(Ben, ["Pasta"], { version: old.version, seen: [] });
      await untilWaitingFor(tx);
      return { picking };
    });
    const reply = await waiting.picking;
    expect([reply.status, reply.data.code, reply.data.view.bill.description]).toEqual([409, "changed", "Changed"]);
    // The same when the expense, and with it the link, goes while someone saves.
    const ended = await sql.begin(async (tx) => {
      await tx`update expenses set deleted_at = now() where id = ${id}`;
      const picking = pick(Ben, ["Pasta"], { version: reply.data.view.version, seen: [] });
      await untilWaitingFor(tx);
      return { picking };
    });
    expect((await ended.picking).status).toBe(404);
  });

  test("someone who's archived can't be chosen and doesn't count, and someone deleted takes their picks along", async () => {
    const { anna, group, Ben, Cleo, Dan, pick, view, link, items } = await dinner();
    for (const who of [Ben, Cleo, Dan]) await pick(who, ["Wine"]);
    await anna.must("PATCH", group.path(`/members/${Ben}`), { archived: true });
    // Picks aren't history.
    await anna.must("DELETE", group.path(`/members/${Cleo}`));
    expect((await view()).people.map((p) => p.name)).toEqual(["Anna", "Dan"]);
    for (const { picks } of [await view(), (await link())!]) expect(picks).toEqual({ [Dan]: [items.Wine] });
  });

  test("the link stays when whoever made it leaves", async () => {
    const { group, id, view, pick, Ben } = await dinner();
    const [{ id: gone }] = await sql`insert into members (group_id, name) values (${group.id}, 'Gone') returning id`;
    await sql`update pick_links set made_by = ${gone} where expense_id = ${id}`;
    await sql`delete from members where id = ${gone}`;
    expect((await view()).bill.description).toBe("Dinner");
    expect((await pick(Ben, ["Wine"])).status).toBe(200);
  });
});

describe("using the picks", () => {
  test("saves the expense like any other, ends the link, and says so in the activity", async () => {
    const { anna, group, Anna, Ben, Cleo, path, pick, link, filled, token } = await dinner();
    await pick(Ben, ["Pasta", "Wine"]);
    await pick(Cleo, ["Wine"]);
    const { picks_version } = (await link())!;
    const body = await filled({ Pasta: [Ben], Pizza: [Anna], Wine: [Ben, Cleo] });
    // All of the usual checks apply.
    const before = await groupRows(group.id);
    const unfilled = await anna.send("PUT", path, { ...(await filled({ Pasta: [Ben], Pizza: [], Wine: [Ben] })), picks: { version: picks_version } });
    expect([unfilled.status, unfilled.data.error]).toEqual([400, "Item 2 (“Pizza”): choose who had it."]);
    expect(await groupRows(group.id)).toEqual(before);

    await anna.must("PUT", path, { ...body, picks: { version: picks_version } });
    const { expenses, activity } = await group.state();
    // 44.00 for 40.00 worth of items: 21.00, 10.00 and 9.00.
    expect(Object.fromEntries(expenses[0].splits.map((s) => [s.member_id, s.share_cents]))).toEqual({ [Ben]: 2310, [Anna]: 1100, [Cleo]: 990 });
    expect(activity.slice(0, 2).map((a) => a.message)).toEqual(["Used the picks for “Dinner” (Ben, Cleo)", "Updated “Dinner” — €44.00 paid by Anna"]);
    expect(await link()).toBeNull();
    expect((await open(token)).status).toBe(404);
  });

  test("that changed since it was opened isn't done without saying so", async () => {
    const { anna, group, Anna, Ben, path, pick, link, filled } = await dinner();
    const all = { Pasta: [Anna], Pizza: [Anna], Wine: [Anna] };
    await pick(Ben, ["Pasta"]);
    const { picks_version } = (await link())!;
    await pick(Ben, ["Wine"]);
    const before = await groupRows(group.id);
    const reply = await anna.send("PUT", path, { ...(await filled(all)), picks: { version: picks_version } });
    const { picks_version: now } = (await link())!;
    expect([reply.status, reply.data]).toEqual([
      409,
      { code: "picks_changed", picks_version: now, error: expect.stringContaining("Someone changed what they picked since you opened this.") },
    ]);
    expect(await groupRows(group.id)).toEqual(before);
    await anna.must("DELETE", `${path}/link`);
    const gone = await anna.send("PUT", path, { ...(await filled(all)), picks: { version: now } });
    expect([gone.status, gone.data]).toEqual([409, { code: "picks_changed", picks_version: null, error: expect.stringContaining("The link was turned off") }]);
    // After that it's an edit like any other.
    await anna.must("PUT", path, await filled(all));
  });

  test("twice at once only works once, and picks at the same moment are either in it or refused", async () => {
    const { anna, group, Anna, Ben, Cleo, path, pick, link, filled } = await dinner();
    await pick(Ben, ["Pasta"]);
    const body = { ...(await filled({ Pasta: [Ben], Pizza: [Anna], Wine: [Anna] })), picks: { version: (await link())!.picks_version } };
    const [a, b, late] = await Promise.all([anna.send("PUT", path, body), anna.send("PUT", path, body), pick(Cleo, ["Wine"])]);
    if (late.status === 200) expect([a.status, b.status]).toEqual([409, 409]);
    else {
      expect(late.status).toBe(404);
      expect([a.status, b.status].toSorted()).toEqual([200, 409]);
    }
    expect((await messages(group)).filter((m) => m.startsWith("Used the picks"))).toHaveLength(late.status === 200 ? 0 : 1);
  });

  test("an edit without them leaves the link and the picks alone", async () => {
    const { anna, Anna, Ben, path, pick, link, filled } = await dinner();
    await pick(Ben, ["Pasta"]);
    const before = await link();
    await anna.must("PUT", path, await filled({ Pasta: [Anna], Pizza: [Ben], Wine: [Ben] }));
    expect(await link()).toMatchObject({ token: before!.token, picks: before!.picks });
  });
});

test("whoever made the link is told once, when the first picks are in", async () => {
  const { anna, group, Ben, Cleo, pick, id, make } = await dinner();
  const ben = await newUser("Ben");
  await group.join(ben, "Ben");
  const [device, other] = [new Device(), new Device()];
  await anna.must("PUT", "/api/push", { subscription: device.subscription, hide_details: false });
  await ben.must("PUT", "/api/push", { subscription: other.subscription, hide_details: false });
  await pick(Ben, []);
  await pick(Ben, ["Pasta"]);
  expect(await device.messages()).toEqual([{ title: "Flat", body: "The first picks for “Dinner” are in, for Ben.", url: `/groups/${group.id}?expense=${id}`, tag: `picks-${id}` }]);
  await pick(Cleo, ["Wine"]);
  await make(true);
  await Bun.sleep(500);
  expect(await device.messages()).toHaveLength(1);
  expect(await other.messages(0)).toHaveLength(0);
});

test("the token is in no log and no activity, and the page for it is the same for everyone", async () => {
  const { group, token, pick, Ben, make } = await dinner();
  await pick(Ben, ["Pasta"]);
  await open(token);
  const second = await make(true);
  const log = readFileSync(join(ROOT, "e2e/.output/server.log"), "utf8");
  const { activity } = await groupRows(group.id);
  for (const secret of [token, second]) {
    expect(log).not.toContain(secret);
    expect(JSON.stringify([activity, await group.state()])).not.toContain(secret);
  }
  const page = await visitor.send("GET", "/pick");
  expect(page.status).toBe(200);
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(page.text).toContain('<meta name="robots" content="noindex, nofollow"/>');
  expect(page.text).toContain('<meta property="og:description" content="Someone shared a bill with you. Open it to pick what you had."/>');
});
