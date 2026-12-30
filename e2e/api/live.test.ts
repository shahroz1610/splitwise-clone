import { afterAll, describe, expect, test } from "bun:test";
import { Client } from "../support/client";
import { sql } from "../support/database";
import { expense, type Group, itemized, NO_SUCH_ID, newGroup, newUser, payment, schedule, stack, type User, utcDate } from "../support/fixtures";
import { PNG } from "../support/images";
import { Listener, topicOf } from "../support/live";
import { readSession, writeSession } from "../support/session";

const listeners: Listener[] = [];
afterAll(() => Promise.all(listeners.map((l) => l.leave())));

const tokenOf = (user: Client) => readSession(user).data.access_token;
function listen(topic: string, token: string | null, options?: ConstructorParameters<typeof Listener>[2]) {
  const listener = new Listener(topic, token, options);
  listeners.push(listener);
  return listener;
}

/** One message that says nothing. */
const ONE: { event: string; hasId: boolean; rest: Record<string, unknown> }[] = [{ event: "changed", hasId: true, rest: {} }];
const REFUSED = expect.stringMatching(/^CHANNEL_ERROR: Unauthorized/);

/** Anna's group, which Ben is in as well. */
async function flat() {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Flat", people: ["Ben", "Cleo"] });
  await group.join(ben, "Ben");
  return { anna, ben, group, topic: topicOf(group), ...(group.people as { Anna: string; Ben: string; Cleo: string }) };
}

test("someone in a group hears once about everything that changes in it, and nothing about what it was", async () => {
  const { anna, ben, group, topic, Anna, Ben, Cleo } = await flat();
  const listener = await listen(topic, tokenOf(ben)).ready();
  /** `change` happens, and Ben hears this. */
  const hears = async (what: string, change: () => Promise<unknown>, expected: typeof ONE = ONE) => {
    const result = await change();
    expect({ [what]: await listener.since() }).toEqual({ [what]: expected });
    return result;
  };
  const send = (method: string, path: string, body?: unknown) => () => anna.must(method, group.path(path), body);

  const { id } = (await hears("add an expense", send("POST", "/expenses", expense({ paidBy: Anna, among: [Ben] })))) as { id: string };
  await hears("change it", send("PUT", `/expenses/${id}`, expense({ paidBy: Anna, among: [Ben, Cleo], cents: 2000 })));
  const { id: paid } = (await hears("add a payment", send("POST", "/payments", payment(Ben, Anna, 1000, { [id]: 1000 })))) as { id: string };
  // It takes some of the payment's part along, which is another entry in the activity.
  await hears("lower what the payment can be for", send("PUT", `/expenses/${id}`, expense({ paidBy: Anna, among: [Ben, Cleo], cents: 1000 })));
  expect((await group.state()).activity[0].kind).toBe("payment_covers_less");
  await hears("change the payment", send("PATCH", `/payments/${paid}`, payment(Ben, Anna, 200)));
  await hears("delete the payment", send("DELETE", `/payments/${paid}`));

  const comments = `/expenses/${id}/comments`;
  const comment = (await hears("add a comment", send("POST", comments, { body: "Hello" }))) as { id: string };
  await hears("delete the comment", send("DELETE", `${comments}/${comment.id}`));
  const photo = `/expenses/${id}/photos/${crypto.randomUUID()}`;
  await hears("add a photo", send("PUT", photo, new Blob([PNG], { type: "image/png" })));
  await hears("remove the photo", send("DELETE", photo));
  await hears("delete the expense", send("DELETE", `/expenses/${id}`));
  const [{ id: entry }] = (await group.state()).activity;
  await hears("restore it", send("POST", `/activity/${entry}/restore`));

  const bill = itemized({
    paidBy: Anna,
    items: [
      ["Tea", 100, [Anna]],
      ["Soup", 700, [Anna]],
    ],
  });
  const { id: itemizedId } = (await hears("add an expense by item", send("POST", "/expenses", bill))) as { id: string };
  const { link } = (await hears("make a link for picking", send("POST", `/expenses/${itemizedId}/link`, {}))) as { link: { token: string } };
  const visitor = new Client();
  const open = () => visitor.must("POST", "/api/picks/open", { token: link.token });
  const [tea, soup] = (await open()).bill.items.map((i: { id: string }) => i.id);
  const pick = (item_ids: string[], seen: string[]) => async () =>
    visitor.must("PUT", "/api/picks", { token: link.token, member_id: Ben, item_ids, seen, version: (await open()).version });
  await hears("pick", pick([tea], []));
  await hears("pick something else, which takes one away and adds one", pick([soup], [tea]));
  await hears("pick nothing", pick([], [soup]));
  await hears("pick nothing again", pick([], []), []);
  await hears("pick once more", pick([tea], []));
  await hears("turn the link off, which takes the picks along", send("DELETE", `/expenses/${itemizedId}/link`));

  const rent = { paidBy: Anna, among: [Ben], date: utcDate(5) };
  const { id: repeating } = (await hears("add an expense that repeats", send("POST", "/schedules", schedule(rent)))) as { id: string };
  await hears("change that", send("PUT", `/schedules/${repeating}`, schedule({ ...rent, cents: 100, date: null })));
  await hears("stop it", send("DELETE", `/schedules/${repeating}`));

  await hears("change the settings", send("PATCH", "/settings", { group_name: "House" }));
  await hears("add a category", send("POST", "/categories", { label: "Pets" }));
  await hears("rename a category", send("PATCH", "/categories/food", { label: "Meals" }));
  await hears("remove a category that's in use", send("DELETE", "/categories/food"));
  await hears("add a person", send("POST", "/members", { name: "Dan" }));
  const dan = (await group.state()).members.find((m) => m.name === "Dan")!.id;
  await hears("rename a person", send("PATCH", `/members/${Cleo}`, { name: "Clea" }));
  await hears("archive a person", send("PATCH", `/members/${dan}`, { archived: true }));
  await hears("restore a person", send("PATCH", `/members/${dan}`, { archived: false }));
  await hears("delete a person", send("DELETE", `/members/${dan}`));
  const [cleo, eve, code] = await Promise.all([newUser("Cleo"), newUser("Eve"), group.inviteCode()]);
  await hears("join as someone who's there", () => cleo.must("POST", "/api/join", { code, member_id: Cleo }));
  await hears("join as someone new", () => eve.must("POST", "/api/join", { code, name: "Eve" }));
  await hears("replace the invite link", send("POST", "/invite", {}));
  const csv = `Date,Description,Category,Cost,Currency,A,B\n${[1, 2, 3].map((n) => `2026-07-0${n},Lunch,General,20.00,USD,10.00,-10.00\n`).join("")}`;
  await hears("import several rows", send("POST", "/import", { csv, people: [{ member_id: Anna }, { member_id: Ben }] }));

  // Personal, and nothing changes for anyone else.
  await hears("turn notifications off", send("PATCH", "/notifications", { on: false }), []);
  await hears("only look at it", () => group.state(), []);
}, 60_000);

test("expenses that repeat and were due are one message, however many there are, and so is one that's only passed over", async () => {
  const { ben, group, topic, Anna, Ben } = await flat();
  const listener = await listen(topic, tokenOf(ben)).ready();
  const id = await group.addSchedule({ paidBy: Anna, among: [Ben], frequency: "weekly" });
  const back = (days: number) => sql`update schedules set start_date = ${utcDate(-days)}, next_number = 0 where id = ${id}`;
  await back(70);
  await listener.since();
  expect((await group.state()).expenses).toHaveLength(11);
  expect(await listener.since()).toEqual(ONE);

  // All of these dates have their expense, so nothing is added and nothing is in the activity. Only the next date is another one.
  await back(70);
  await listener.since();
  const [{ next_date }] = (await group.state()).schedules;
  expect(next_date > utcDate()).toBe(true);
  expect(await listener.since()).toEqual(ONE);
});

describe("nobody else gets to listen", () => {
  /** Someone tries to, while Ben hears of the change. */
  async function expectRefused(world: { anna: User; ben: User; group: Group; topic: string }, tries: Listener[]) {
    const ben = await listen(world.topic, tokenOf(world.ben)).ready();
    expect(await Promise.all(tries.map((t) => t.joined))).toEqual(tries.map(() => REFUSED));
    await world.anna.must("PATCH", world.group.path("/settings"), { group_name: "House" });
    expect(await ben.since()).toEqual(ONE);
  }

  test("with an account in another group, or no account at all", async () => {
    const world = await flat();
    const mallory = await newUser("Mallory");
    await newGroup(mallory);
    await expectRefused(world, [listen(world.topic, tokenOf(mallory)), listen(world.topic, null), listen(world.topic, stack.anonKey)]);
  });

  test("once they were archived", async () => {
    const world = await flat();
    const cleo = await newUser("Cleo");
    await world.group.join(cleo, "Cleo");
    // While they were in it, it worked.
    const before = await listen(world.topic, tokenOf(cleo)).ready();
    await world.group.addExpense({ paidBy: world.Cleo, among: [world.Cleo] });
    await world.anna.must("PATCH", world.group.path(`/members/${world.Cleo}`), { archived: true });
    await expectRefused(world, [listen(world.topic, tokenOf(cleo))]);
    // One that's open already is looked at again when its token is renewed, and put out.
    await cleo.signIn();
    await before.renew(tokenOf(cleo));
    await before.ended;
  });

  test("with a sign-in that has ended, although its token is still good", async () => {
    const world = await flat();
    const other = await newUser("Dan");
    await other.must("POST", "/api/join", { code: await world.group.inviteCode(), name: "Dan" });
    const token = tokenOf(other);
    await (await listen(world.topic, token).ready()).leave();
    await other.must("POST", "/auth/signout", {});
    await expectRefused(world, [listen(world.topic, token)]);
  });

  test("to anything that isn't the channel of a group they're in", async () => {
    const world = await flat();
    const { id } = world.group;
    const topics = [`group:${NO_SUCH_ID}`, `group:${id.toUpperCase()}`, `group:${id} `, `group:${id}'--`, "group:", "group:nonsense", id, "group:%"];
    await expectRefused(
      world,
      topics.map((topic) => listen(topic, tokenOf(world.ben))),
    );
  });

  test("the public channel with the same name is another one, where nothing is said", async () => {
    const { anna, ben, group, topic } = await flat();
    const [inside, outside] = await Promise.all([listen(topic, tokenOf(ben)).ready(), listen(topic, tokenOf(await newUser("Mallory")), { isPrivate: false }).ready()]);
    await anna.must("PATCH", group.path("/settings"), { group_name: "House" });
    expect([await inside.since(), await outside.since()]).toEqual([ONE, []]);
  });

  test("and asking the database says the same about a group that's there and one that isn't", async () => {
    const [{ ben, topic }, mallory] = [await flat(), await newUser("Mallory")];
    const ask = async (token: string, p_topic: string | null) => {
      const res = await fetch(`${stack.apiUrl}/rest/v1/rpc/may_listen`, {
        method: "POST",
        headers: { apikey: stack.anonKey, authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ p_topic }),
      });
      return [res.status, await res.json()];
    };
    expect(await ask(tokenOf(ben), topic)).toEqual([200, true]);
    for (const other of [topic, `group:${NO_SUCH_ID}`, "nonsense", "", null]) expect(await ask(tokenOf(mallory), other)).toEqual([200, false]);
    expect((await ask(stack.anonKey, topic))[0]).toBe(401);
  });
});

test("nobody can send anything from a browser, not even someone in the group", async () => {
  const { anna, ben, topic } = await flat();
  const mallory = await newUser("Mallory");
  const [listener, sender, outside] = await Promise.all([
    listen(topic, tokenOf(ben)).ready(),
    listen(topic, tokenOf(anna)).ready(),
    listen(topic, tokenOf(mallory), { isPrivate: false }).ready(),
  ]);
  const message = { type: "broadcast", event: "changed", payload: {} } as const;
  expect(await sender.channel.send(message)).toBe("error");
  // On the public channel anyone can say what they like, but nobody in the group listens there.
  expect(await outside.channel.send(message)).toBe("ok");
  for (const token of [tokenOf(anna), tokenOf(mallory), stack.anonKey]) {
    for (const isPrivate of [true, false]) {
      await fetch(`${stack.apiUrl}/realtime/v1/api/broadcast`, {
        method: "POST",
        headers: { apikey: stack.anonKey, authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ topic, event: "changed", payload: {}, private: isPrivate }] }),
      });
    }
  }
  expect(await listener.since()).toEqual([]);
});

describe("what a browser gets to connect with", () => {
  test("is the public key and the token it has, and nothing else", async () => {
    const { anna, group } = await flat();
    const reply = await anna.send("GET", "/api/live");
    const { access_token, refresh_token } = readSession(anna).data;
    expect(reply.data).toEqual({
      url: stack.apiUrl,
      key: stack.anonKey,
      token: access_token,
      valid_for: expect.any(Number),
      // So that the page can tell whether it's still the account it shows.
      account: (await group.state()).viewer.account,
    });
    expect(reply.data.valid_for).toBeWithin(3000, 3601);
    expect(reply.headers.get("cache-control")).toBe("no-store");
    for (const secret of [refresh_token, stack.serviceRoleKey]) expect(reply.text).not.toContain(secret);
    expect(await listen(topicOf(group), reply.data.token).joined).toBe("SUBSCRIBED");
  });

  test("is a new token when the old one is about to run out", async () => {
    const anna = await newUser("Anna");
    const { cookie, data } = readSession(anna);
    writeSession(anna, cookie, { ...data, expires_at: Math.floor(Date.now() / 1000) + 79 });
    const reply = await anna.must("GET", "/api/live");
    expect(reply.token).not.toBe(data.access_token);
    expect(reply.token).toBe(tokenOf(anna));
    expect(reply.valid_for).toBeGreaterThan(3000);
  });

  test("is nothing for someone who's signed out, also with a copy of a session that has ended", async () => {
    const anna = await newUser("Anna");
    const copy = new Client();
    for (const [name, value] of anna.cookies) copy.cookies.set(name, value);
    expect((await copy.send("GET", "/api/live")).status).toBe(200);
    await anna.must("POST", "/auth/signout", {});
    for (const client of [new Client(), anna, copy]) {
      const { status, data } = await client.send("GET", "/api/live");
      expect([status, data]).toEqual([401, { error: "Sign in to continue." }]);
    }
  });

  test("works with a key of the new kind as well", async () => {
    const { ben, group } = await flat();
    // Only the stack itself has one so far.
    const { PUBLISHABLE_KEY: key } = JSON.parse(process.env.SPLITWISELY_LOCAL_STACK!) as { PUBLISHABLE_KEY: string };
    expect(key).toStartWith("sb_publishable_");
    await listen(topicOf(group), tokenOf(ben), { key }).ready();
  });
});
