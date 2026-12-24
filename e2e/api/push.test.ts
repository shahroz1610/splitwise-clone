import { describe, expect, test } from "bun:test";
import { emailedCode } from "../../scripts/mailbox";
import { Client } from "../support/client";
import { groupRows, sql, untilWaitingFor, userId } from "../support/database";
import { expense, type Group, newGroup, newUser, payment, stack, User, utcDate } from "../support/fixtures";
import { Device, vapidClaims } from "../support/push";
import { readSession, refresh } from "../support/session";

const turnOn = (user: User, device: Device, hide_details = false) => user.must("PUT", "/api/push", { subscription: device.subscription, hide_details });
const status = (user: User, device: Device) => user.must("POST", "/api/push", { endpoint: device.endpoint });
const endpoints = async (user: User) =>
  (await sql`select endpoint from push_subscriptions where user_id = ${await userId(user.email)} order by created_at`).map((r: { endpoint: string }) => r.endpoint);

/** Which sign-in someone's token is from. */
const sessionId = (user: User): string => JSON.parse(Buffer.from(readSession(user).data.access_token.split(".")[1], "base64url").toString()).session_id;

/** Anna, Ben and Cleo in a group, each with a device, and Dan, who hasn't joined. */
async function flat() {
  const [anna, ben, cleo] = await Promise.all(["Anna", "Ben", "Cleo"].map(newUser));
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo", "Dan"] });
  await group.join(ben, "Ben");
  await group.join(cleo, "Cleo");
  const devices = { anna: new Device(), ben: new Device(), cleo: new Device() };
  await Promise.all([turnOn(anna, devices.anna), turnOn(ben, devices.ben), turnOn(cleo, devices.cleo)]);
  return { anna, ben, cleo, group, p: group.people, devices };
}

/** What someone got by the time a later message, about a payment by `by`, has arrived there. So nothing that was left out is still on its way. */
async function allOf(device: Device, group: Group, to: string, by: User, count: number) {
  const from = Object.values(group.people).find((id) => id !== to)!;
  await by.must("POST", group.path("/payments"), payment(from, to, 77));
  const list = await device.messages(count + 1);
  // Messages of two requests can overtake each other.
  await Bun.sleep(300);
  const all = (await device.received()).map((m) => device.read(m));
  expect(all).toHaveLength(count + 1);
  return list.filter((m) => !m.body.includes("€0.77")).map((m) => m.body);
}

describe("who is told what", () => {
  test("a new expense: whoever is on it, except the one who added it, encrypted and signed", async () => {
    const { anna, group, p, devices } = await flat();
    const id = await group.addExpense({ paidBy: p.Anna, among: [p.Anna, p.Ben, p.Dan], cents: 3000 });
    expect(await devices.ben.messages()).toEqual([
      { title: "Flat", body: "Anna added “Dinner” — €30.00. You owe €10.00.", url: `/groups/${group.id}?expense=${id}`, tag: `expense-${id}` },
    ]);
    const [{ headers, body }] = await devices.ben.received();
    expect(Buffer.from(body, "base64").toString("latin1")).not.toContain("Dinner");
    expect(headers).toMatchObject({ "content-encoding": "aes128gcm", ttl: "86400" });
    const { key } = await status(anna, devices.anna);
    const claims = vapidClaims(headers.authorization, key);
    expect(claims).toMatchObject({ aud: new URL(devices.ben.endpoint).origin, sub: "mailto:nobody@example.com" });
    expect(claims.exp).toBeLessThan(Date.now() / 1000 + 24 * 3600);
    expect(await allOf(devices.cleo, group, p.Cleo, anna, 0)).toEqual([]);
    expect(await devices.anna.received()).toEqual([]);
  });

  test("an expense that's split by item: what someone's items come to", async () => {
    const { anna, group, p, devices } = await flat();
    const items: [string, number, string[]][] = [
      ["Pasta", 1000, [p.Ben]],
      ["Wine", 3000, [p.Anna, p.Ben]],
    ];
    await group.addItemized({ paidBy: p.Anna, items, tip: 400 });
    expect((await devices.ben.messages())[0].body).toBe("Anna added “Dinner” — €44.00. You owe €27.50.");
    expect(await allOf(devices.cleo, group, p.Cleo, anna, 0)).toEqual([]);
  });

  test("an edit: the ones on it before and after", async () => {
    const { ben, group, p, devices } = await flat();
    const id = await group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 3000 });
    await devices.ben.messages();
    await group.owner.must("PUT", group.path(`/expenses/${id}`), expense({ paidBy: p.Anna, among: [p.Cleo], cents: 4000 }));
    expect((await devices.ben.messages(2))[1].body).toBe("Anna changed “Dinner” — €40.00. You're no longer on it.");
    expect((await devices.cleo.messages())[0].body).toBe("Anna changed “Dinner” — €40.00. You owe €40.00.");
    await ben.must("PUT", group.path(`/expenses/${id}`), expense({ paidBy: p.Anna, among: [p.Cleo], cents: 5000 }));
    expect((await devices.anna.messages())[0].body).toBe("Ben changed “Dinner” — €50.00. You get back €50.00.");
  });

  test("a payment, and changing, deleting and restoring one", async () => {
    const { anna, cleo, group, p, devices } = await flat();
    const id = await group.addPayment(p.Ben, p.Anna, 500);
    await anna.must("PATCH", group.path(`/payments/${id}`), payment(p.Cleo, p.Anna, 600));
    expect((await devices.ben.messages(2)).map((m) => m.body).toSorted()).toEqual([
      "Anna changed a payment: Cleo paid Anna €6.00.",
      "Anna recorded a payment: you paid Anna €5.00.",
    ]);
    await devices.cleo.messages();
    await anna.must("DELETE", group.path(`/payments/${id}`));
    expect((await devices.cleo.messages(2))[1]).toMatchObject({ body: "Anna deleted a payment: you paid Anna €6.00.", url: `/groups/${group.id}#activity` });
    await cleo.must("POST", group.path(`/activity/${(await group.state()).activity[0].id}/restore`));
    expect((await devices.anna.messages())[0].body).toBe("Cleo restored a payment: Cleo paid you €6.00.");
  });

  test("a comment, without quoting it, and deleting and restoring an expense", async () => {
    const { anna, ben, group, p, devices } = await flat();
    const id = await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
    await devices.ben.messages();
    await ben.must("POST", group.path(`/expenses/${id}/comments`), { body: "Top secret" });
    expect((await devices.anna.messages())[0]).toMatchObject({ body: "Ben commented on “Dinner”.", url: `/groups/${group.id}?expense=${id}` });
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    expect((await devices.ben.messages(2))[1]).toMatchObject({ body: "Anna deleted “Dinner” — €10.00.", url: `/groups/${group.id}#activity` });
    await anna.must("POST", group.path(`/activity/${(await group.state()).activity[0].id}/restore`));
    expect((await devices.ben.messages(3))[2].body).toBe("Anna restored “Dinner” — €10.00. You owe €10.00.");
    expect(await allOf(devices.cleo, group, p.Cleo, anna, 0)).toEqual([]);
  });

  test("an expense that repeats: everyone on it except who just added it, and once if there are several", async () => {
    const { anna, group, p, devices } = await flat();
    const rent = { paidBy: p.Anna, among: [p.Anna, p.Ben], cents: 90000 };
    const id = await group.addSchedule(rent);
    const [message] = await devices.ben.messages();
    expect(message.body).toBe("Added as it repeats: “Rent” — €900.00. You owe €450.00.");
    expect(message.url).toStartWith(`/groups/${group.id}?expense=`);
    await group.addSchedule({ ...rent, frequency: "weekly", date: utcDate(-21) });
    expect((await devices.ben.messages(2))[1]).toMatchObject({ body: "4 expenses that repeat were added.", url: `/groups/${group.id}` });
    await Bun.sleep(300);
    expect(await devices.anna.received()).toEqual([]);
    // Nobody did these, whoever loads the page.
    await sql`update schedules set start_date = start_date - 40 where id = ${id}`;
    await group.state(anna);
    expect((await devices.ben.messages(3))[2].body).toStartWith("Added as it repeats: “Rent”");
    expect((await devices.anna.messages())[0].body).toContain("You get back €450.00.");
  });

  test("an import tells nobody", async () => {
    const { anna, group, p, devices } = await flat();
    const csv = "Date,Description,Category,Cost,Currency,A,B\n2026-07-04,x,General,20.00,EUR,10.00,-10.00\n";
    await anna.must("POST", group.path("/import"), { csv, people: [{ member_id: p.Anna }, { member_id: p.Ben }] });
    expect(await allOf(devices.ben, group, p.Ben, anna, 0)).toEqual([]);
  });

  test("nobody who turned the group off, left it, or hides the details", async () => {
    const { anna, ben, cleo, group, p, devices } = await flat();
    await ben.must("PATCH", group.path("/notifications"), { on: false });
    expect([(await group.state(ben)).viewer.notifications, (await group.state()).viewer.notifications]).toEqual([false, true]);
    await turnOn(cleo, devices.cleo, true);
    const all = { paidBy: p.Anna, among: [p.Ben, p.Cleo] };
    const id = await group.addExpense(all);
    expect(await devices.cleo.messages()).toEqual([
      { title: "Splitwisely", body: "Something changed in one of your groups.", url: `/groups/${group.id}?expense=${id}`, tag: `expense-${id}` },
    ]);
    // Another group isn't affected.
    const other = await newGroup(anna, { name: "Other", currency: "EUR", people: ["Ben"] });
    await other.join(ben, "Ben");
    await other.addExpense({ paidBy: other.people.Anna, among: [other.people.Ben] });
    expect((await devices.ben.messages()).map((m) => m.title)).toEqual(["Other"]);

    await ben.must("PATCH", group.path("/notifications"), { on: true });
    expect((await ben.send("PATCH", group.path("/notifications"), { on: "yes" })).status).toBe(400);
    await sql`update members set archived = true where id = ${p.Ben}`;
    await group.addExpense(all);
    await devices.cleo.messages(2);
    await Bun.sleep(300);
    expect(await devices.ben.received()).toHaveLength(1);
  });
});

describe("a push service that doesn't work", () => {
  test("never keeps a change from being saved, or holds it up", async () => {
    const { ben, group, p } = await flat();
    const [gone, broken, slow, redirect] = (["gone", "broken", "slow", "redirect"] as const).map((kind) => new Device(kind));
    for (const device of [gone, broken, slow, redirect]) await turnOn(ben, device);
    const started = performance.now();
    await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
    expect(performance.now() - started).toBeLessThan(3000);
    for (const device of [gone, broken, slow, redirect]) await device.messages();
    // Only the one that's gone is forgotten.
    for (const deadline = Date.now() + 5000; (await endpoints(ben)).includes(gone.endpoint) && Date.now() < deadline; ) await Bun.sleep(50);
    expect(await endpoints(ben)).toEqual(expect.arrayContaining([broken, slow, redirect].map((d) => d.endpoint)));
    expect(await endpoints(ben)).not.toContain(gone.endpoint);
    // A redirect isn't followed, because only the address itself was checked.
    expect(await (await fetch(redirect.endpoint.replace("/redirect/", "/ok/"))).json()).toEqual([]);
  });
});

describe("devices", () => {
  test("only addresses of push services, with keys that work", async () => {
    const anna = await newUser("Anna");
    const { subscription } = new Device();
    for (const endpoint of ["https://example.com/x", "http://127.0.0.1:54321/rest/v1/", "http://169.254.169.254/", "https://fcm.googleapis.com:444/x", "", undefined])
      expect((await anna.send("PUT", "/api/push", { subscription: { ...subscription, endpoint }, hide_details: false })).status, String(endpoint)).toBe(400);
    for (const keys of [undefined, {}, { ...subscription.keys, p256dh: "x" }, { ...subscription.keys, auth: "" }])
      expect((await anna.send("PUT", "/api/push", { subscription: { ...subscription, keys }, hide_details: false })).status).toBe(400);
    expect((await anna.send("PUT", "/api/push", {})).status).toBe(400);
    expect(await endpoints(anna)).toEqual([]);
  });

  test("on, with or without details, and off", async () => {
    const anna = await newUser("Anna");
    const device = new Device();
    expect(await status(anna, device)).toMatchObject({ key: expect.any(String), on: false });
    await turnOn(anna, device);
    expect(await status(anna, device)).toMatchObject({ on: true, hide_details: false });
    await turnOn(anna, device, true);
    expect(await status(anna, device)).toMatchObject({ on: true, hide_details: true });
    await anna.must("DELETE", "/api/push", { endpoint: device.endpoint });
    expect(await status(anna, device)).toMatchObject({ on: false });
  });

  test("the same browser with another account moves to that one", async () => {
    const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
    const device = new Device();
    await turnOn(anna, device, true);
    expect(await status(ben, device)).toMatchObject({ on: false, hide_details: false });
    await turnOn(ben, device);
    expect([await endpoints(anna), await endpoints(ben)]).toEqual([[], [device.endpoint]]);
    expect(await status(anna, device)).toMatchObject({ on: false });
  });

  test("at most ten for each account, also when they're turned on at the same time", async () => {
    const anna = await newUser("Anna");
    const devices = Array.from({ length: 13 }, () => new Device());
    await turnOn(anna, devices[0]);
    await Promise.all(devices.slice(1).map((d) => turnOn(anna, d)));
    const left = await endpoints(anna);
    expect(left).toHaveLength(10);
    expect(left).not.toContain(devices[0].endpoint);
  });

  test("a new address from the browser takes the place of the old one, but only for the same account", async () => {
    const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
    const [old, renewed] = [new Device(), new Device()];
    await turnOn(anna, old, true);
    const body = { subscription: renewed.subscription, replaces: old.endpoint };
    expect((await ben.send("PUT", "/api/push", body)).status).toBe(409);
    expect((await ben.send("PUT", "/api/push", { subscription: renewed.subscription })).status).toBe(409);
    await anna.must("PUT", "/api/push", body);
    expect([await endpoints(anna), await endpoints(ben)]).toEqual([[renewed.endpoint], []]);
    expect(await status(anna, renewed)).toMatchObject({ on: true, hide_details: true });
  });

  test("signing out turns off this device, and no other", async () => {
    const { anna, ben, group, p, devices } = await flat();
    const [other, laptop] = [new Device(), new User("Ben", ben.email)];
    await laptop.signIn();
    await turnOn(laptop, other);
    await ben.must("POST", "/auth/signout", { endpoint: devices.ben.endpoint });
    expect((await ben.send("GET", "/api/groups")).status).toBe(401);
    expect(await endpoints(ben)).toEqual([other.endpoint]);
    await anna.must("POST", group.path("/expenses"), expense({ paidBy: p.Anna, among: [p.Ben] }));
    await other.messages();
    await Bun.sleep(300);
    expect(await devices.ben.received()).toEqual([]);
  });

  /** Someone with two devices that are signed in on their own, in a group with Anna. */
  async function twoDevices() {
    const [anna, phone] = await Promise.all([newUser("Anna"), newUser("Ben")]);
    const laptop = new User("Ben", phone.email);
    await laptop.signIn();
    const group = await newGroup(anna, { people: ["Ben"] });
    await group.join(phone, "Ben");
    const on = { phone: new Device(), laptop: new Device() };
    await turnOn(phone, on.phone);
    await turnOn(laptop, on.laptop);
    /** Which of them get a message now. */
    const reached = async () => {
      const before = { phone: (await on.phone.received()).length, laptop: (await on.laptop.received()).length };
      await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben] });
      await Bun.sleep(700);
      return { phone: (await on.phone.received()).length > before.phone, laptop: (await on.laptop.received()).length > before.laptop };
    };
    const signedIn = async (user: User) => (await user.send("GET", "/api/groups")).status === 200;
    return { phone, laptop, on, reached, signedIn };
  }

  test("after signing out on one device the other one goes on, also once its session is renewed", async () => {
    const { phone, laptop, on, reached, signedIn } = await twoDevices();
    expect(await reached()).toEqual({ phone: true, laptop: true });
    await phone.must("POST", "/auth/signout", { endpoint: on.phone.endpoint });
    expect([await signedIn(phone), await signedIn(laptop)]).toEqual([false, true]);
    expect((await refresh(readSession(laptop).data)).status).toBe(200);
    expect(await reached()).toEqual({ phone: false, laptop: true });
  });

  test("a device that couldn't say which one it is when it signed out gets nothing either", async () => {
    const { phone, reached } = await twoDevices();
    await phone.must("POST", "/auth/signout");
    expect(await reached()).toEqual({ phone: false, laptop: true });
  });

  test("signing out on all devices ends every session and all notifications", async () => {
    const { phone, laptop, on, reached } = await twoDevices();
    const copy = readSession(laptop).data;
    await phone.must("POST", "/auth/signout", { endpoint: on.phone.endpoint, everywhere: true });
    expect((await refresh(copy)).status).toBe(400);
    expect(await endpoints(phone)).toEqual([]);
    expect(await reached()).toEqual({ phone: false, laptop: false });
  });

  test("signing out on all devices from one whose own sign-in has ended says that it didn't work", async () => {
    const { phone, laptop, on, signedIn } = await twoDevices();
    const other = readSession(laptop).data;
    await sql`delete from auth.sessions where id = ${sessionId(phone)}`;
    const reply = await phone.send("POST", "/auth/signout", { endpoint: on.phone.endpoint, everywhere: true });
    expect(reply.data).toEqual({ ok: false, warning: expect.stringContaining("your other devices couldn't be signed out") });
    expect(await signedIn(phone)).toBe(false);
    expect(await endpoints(laptop)).toEqual([]);
    expect((await refresh(other)).status).toBe(200);
  });

  test("a new password ends the notifications of the other devices", async () => {
    const { phone, laptop, on, reached } = await twoDevices();
    const copy = readSession(laptop).data;
    await phone.must("POST", "/auth/email/reset", { email: phone.email });
    await phone.must("POST", "/auth/email/reset/confirm", { email: phone.email, code: await emailedCode(stack, phone.email), password: "another-password" });
    expect((await refresh(copy)).status).toBe(400);
    // This browser has a new session, and says so when it loads.
    expect(await status(phone, on.phone)).toMatchObject({ on: true });
    expect(await reached()).toEqual({ phone: true, laptop: false });
    // The other one does once its owner signs in again.
    await laptop.signIn("another-password");
    expect(await status(laptop, on.laptop)).toMatchObject({ on: true });
    expect(await reached()).toEqual({ phone: true, laptop: true });
  });

  test("ones whose sign-in has ended make room first, and are forgotten in the end", async () => {
    const { phone, on } = await twoDevices();
    const id = await userId(phone.email);
    // Newer than all the others, but from a session that's gone.
    await sql`update push_subscriptions set session_id = gen_random_uuid(), created_at = now() + interval '1 hour' where endpoint = ${on.laptop.endpoint}`;
    for (let i = 0; i < 9; i++) await turnOn(phone, new Device());
    const left = await endpoints(phone);
    expect([left.length, left.includes(on.laptop.endpoint), left.includes(on.phone.endpoint)]).toEqual([10, false, true]);
    await sql`update push_subscriptions set session_id = gen_random_uuid(), created_at = now() - interval '61 days' where endpoint = ${on.phone.endpoint}`;
    await sql`delete from push_subscriptions where user_id = ${id} and endpoint <> ${on.phone.endpoint}`;
    const device = new Device();
    await turnOn(phone, device);
    expect(await endpoints(phone)).toEqual([device.endpoint]);
  });

  test("a copied session can't turn them on, or keep them on, after signing out", async () => {
    const anna = await newUser("Anna");
    const copy = new Client();
    for (const [name, value] of anna.cookies) copy.cookies.set(name, value);
    const session_id = sessionId(anna);
    const [device, other] = [new Device(), new Device()];
    await turnOn(anna, other);
    await anna.must("POST", "/auth/signout");
    // Signing out turned off what belonged to it. This is as if that had failed.
    expect(await endpoints(anna)).toEqual([]);
    await sql`insert into push_subscriptions (endpoint, user_id, session_id, p256dh, auth) values (${other.endpoint}, ${await userId(anna.email)}, ${session_id}, 'x', 'x')`;
    // The token itself is good until it expires.
    expect((await copy.send("GET", "/api/groups")).status).toBe(200);
    expect((await copy.send("PUT", "/api/push", { subscription: device.subscription, hide_details: false })).status).toBe(401);
    expect((await copy.send("POST", "/api/push", { endpoint: other.endpoint })).status).toBe(401);
    expect(await endpoints(anna)).toEqual([other.endpoint]);
  });

  test("a sign-out that can't end the session says so, and still signs out here", async () => {
    const { phone, on, reached } = await twoDevices();
    const id = sessionId(phone);
    const name = `keep_${id.replaceAll("-", "")}`;
    await sql.unsafe(`create function ${name}() returns trigger language plpgsql as 'begin raise exception ''kept for a test''; end'`);
    await sql.unsafe(`create trigger ${name} before delete on auth.sessions for each row when (old.id = '${id}') execute function ${name}()`);
    try {
      const reply = await phone.send("POST", "/auth/signout", { endpoint: on.phone.endpoint });
      expect([reply.status, reply.data.ok, reply.data.warning]).toEqual([200, false, expect.stringContaining("couldn't be ended")]);
      expect((await phone.send("GET", "/api/groups")).status).toBe(401);
      expect((await reached()).phone).toBe(false);
    } finally {
      await sql.unsafe(`drop function ${name}() cascade`);
    }
  });

  test("nothing without signing in", async () => {
    const device = new Device();
    const anna = await newUser("Anna");
    await turnOn(anna, device);
    for (const [method, body] of [
      ["POST", { endpoint: device.endpoint }],
      ["PUT", { subscription: device.subscription, hide_details: false }],
      ["DELETE", { endpoint: device.endpoint }],
    ] as const)
      expect((await new Client().send(method, "/api/push", body)).status).toBe(401);
    expect(await endpoints(anna)).toEqual([device.endpoint]);
  });
});

describe("reminders", () => {
  test("say what the group's balances say, once in 24 hours for each pair", async () => {
    const { anna, cleo, group, p, devices } = await flat();
    await group.addExpense({ paidBy: p.Anna, among: [p.Anna, p.Ben], cents: 3000 });
    await devices.ben.messages();
    const remind = (user: User) => user.send("POST", group.path("/reminders"), { member_id: p.Ben, amount_cents: 1 });
    const replies = await Promise.all(Array.from({ length: 5 }, () => remind(anna)));
    expect(replies.map((r) => r.status).toSorted()).toEqual([200, 429, 429, 429, 429]);
    expect(replies.find((r) => r.status === 429)!.data.error).toBe("You already reminded Ben in the last 24 hours.");
    expect((await devices.ben.messages(2))[1]).toEqual({
      title: "Flat",
      body: "Anna reminds you: you owe them €15.00.",
      url: `/groups/${group.id}#balances`,
      tag: `reminder-${p.Anna}`,
    });
    // Someone else still can.
    expect((await remind(cleo)).status).toBe(200);
    expect((await devices.ben.messages(3))[2].body).toBe("Cleo reminds you: you owe €15.00.");
    await sql`update reminders set sent_at = sent_at - interval '23 hours 59 minutes' where group_id = ${group.id}`;
    expect((await remind(anna)).status).toBe(429);
    await sql`update reminders set sent_at = sent_at - interval '2 minutes' where group_id = ${group.id}`;
    expect((await remind(anna)).status).toBe(200);
    expect(await devices.ben.messages(4)).toHaveLength(4);
  });

  test("two at the same moment wait for each other in the database, and only one is allowed", async () => {
    const { group, p } = await flat();
    const second = await sql.begin(async (tx) => {
      expect((await tx`select claim_reminder(${group.id}, ${p.Anna}, ${p.Ben}) as ok`)[0].ok).toBe(true);
      const waiting = sql`select claim_reminder(${group.id}, ${p.Anna}, ${p.Ben}) as ok`.then((r) => r[0].ok);
      await untilWaitingFor(tx);
      return { waiting };
    });
    expect(await second.waiting).toBe(false);
  });

  test("not to someone who owes nothing, has no device on, isn't in the group, or yourself", async () => {
    const { anna, ben, group, p, devices } = await flat();
    await group.addExpense({ paidBy: p.Anna, among: [p.Ben, p.Dan], cents: 3000 });
    await devices.ben.messages();
    const remind = async (user: User, member_id: unknown) => {
      const { status, data } = await user.send("POST", group.path("/reminders"), { member_id });
      return [status, data.error];
    };
    const before = await groupRows(group.id);
    expect(await remind(anna, p.Cleo)).toEqual([409, "Cleo doesn't owe anything."]);
    expect(await remind(ben, p.Anna)).toEqual([409, "Anna doesn't owe anything."]);
    expect(await remind(anna, p.Dan)).toEqual([409, "Dan hasn't turned on notifications for this group, so a reminder can't reach them here."]);
    expect((await remind(ben, p.Ben))[0]).toBe(400);
    for (const id of [undefined, "x", crypto.randomUUID()]) expect((await remind(anna, id))[0]).toBe(404);
    await ben.must("PATCH", group.path("/notifications"), { on: false });
    expect((await remind(anna, p.Ben))[0]).toBe(409);
    await ben.must("PATCH", group.path("/notifications"), { on: true });
    expect(await groupRows(group.id)).toEqual(before);
    expect(await devices.ben.received()).toHaveLength(1);
  });

  test("one that may have got through counts", async () => {
    for (const kind of ["slow", "broken"] as const) {
      const { anna, ben, group, p, devices } = await flat();
      await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
      await ben.must("DELETE", "/api/push", { endpoint: devices.ben.endpoint });
      await turnOn(ben, new Device(kind));
      const remind = async () => {
        const { status, data } = await anna.send("POST", group.path("/reminders"), { member_id: p.Ben });
        return [status, data.error];
      };
      expect(await remind(), kind).toEqual([502, "The reminder may not have reached Ben. You can send another one in 24 hours."]);
      expect((await remind())[0], kind).toBe(429);
    }
  });

  test("one that didn't get through doesn't count", async () => {
    const { anna, ben, group, p, devices } = await flat();
    await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
    await ben.must("DELETE", "/api/push", { endpoint: devices.ben.endpoint });
    const gone = new Device("gone");
    await turnOn(ben, gone);
    expect((await anna.send("POST", group.path("/reminders"), { member_id: p.Ben })).status).toBe(502);
    const working = new Device();
    await turnOn(ben, working);
    await anna.must("POST", group.path("/reminders"), { member_id: p.Ben });
    await working.messages();
  });
});
