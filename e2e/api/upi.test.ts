import { describe, expect, test } from "bun:test";
import { Client } from "../support/client";
import { groupRows, sql, userId } from "../support/database";
import { type Group, newGroup, newUser, type User } from "../support/fixtures";
import { readSession } from "../support/session";

const ID = "anna@examplebank";
const NONE = { upi_id: null, recent: false };

const set = (user: Client, upi_id: unknown) => user.send("PUT", "/api/upi", { upi_id });
const own = async (user: Client) => (await user.must("GET", "/api/upi")).upi_id;
/** Where `name` gets paid, as `user` sees it. */
const payee = (user: Client, group: Group, name: string) => user.send("GET", group.path(`/members/${group.people[name]}/upi`));

/** Anna and Ben, both with an account, and Dora without. */
async function trip(currency = "INR") {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Goa", currency, people: ["Ben", "Dora"] });
  await group.join(ben, "Ben");
  return { anna, ben, group };
}

describe("one's own", () => {
  test("can be set, changed and removed, and is the same in every group", async () => {
    const { anna, ben, group } = await trip();
    const other = await newGroup(ben, { currency: "INR", people: ["Anna"] });
    await other.join(anna, "Anna");
    expect(await own(anna)).toBeNull();
    expect((await payee(ben, group, "Anna")).data).toEqual(NONE);
    for (const id of [ID, "9876500000@examplebank"]) {
      expect((await set(anna, `  ${id} `)).status).toBe(200);
      expect(await own(anna)).toBe(id);
      for (const g of [group, other]) expect((await payee(ben, g, "Anna")).data).toEqual({ upi_id: id, recent: true });
    }
    expect(await own(ben)).toBeNull();
    expect((await set(anna, null)).status).toBe(200);
    expect(await own(anna)).toBeNull();
    for (const g of [group, other]) expect((await payee(ben, g, "Anna")).data).toEqual(NONE);
  });

  test("only if it's a UPI ID, and one that isn't leaves the old one", async () => {
    const anna = await newUser("Anna");
    await set(anna, ID);
    for (const wrong of [
      "",
      " ",
      undefined,
      5,
      ["a@bank"],
      { a: 1 },
      "anna",
      "anna@example.com",
      "anna@bank&am=1",
      "anna@bank?pa=eve@bank",
      "javascript:a@bank",
      `${"a".repeat(200)}@bank`,
    ]) {
      const reply = await set(anna, wrong);
      expect(reply.status, String(wrong)).toBe(400);
      expect(reply.data.error).toBeString();
    }
    // Other sites can send this without asking first.
    expect((await anna.send("PUT", "/api/upi", JSON.stringify({ upi_id: "eve@bank" }), { "content-type": "text/plain" })).status).toBe(400);
    expect(await own(anna)).toBe(ID);
    const id = await userId(anna.email);
    for (const wrong of ["anna@bank&am=1", "anna@bank\n", "a@example.com", `${"a".repeat(100)}@bank`])
      await expect((async () => await sql`select save_upi_id(${id}, ${wrong})`)()).rejects.toThrow("upi_ids_upi_id_check");
  });

  test("nobody else can set or remove it, whatever they send", async () => {
    const { anna, ben, group } = await trip();
    await set(anna, ID);
    const annaId = await userId(anna.email);
    const attempts: [string, string, unknown][] = [
      ["PUT", "/api/upi", { upi_id: "eve@examplebank", user_id: annaId, p_user_id: annaId, member_id: group.people.Anna, email: anna.email }],
      ["PUT", `/api/upi?user_id=${annaId}`, { upi_id: "eve@examplebank" }],
      ["PATCH", group.path(`/members/${group.people.Anna}`), { upi_id: "eve@examplebank" }],
      ["PATCH", group.path(`/members/${group.people.Dora}`), { upi_id: "eve@examplebank", auth_user_id: annaId }],
      ["POST", group.path("/members"), { name: "Eve", upi_id: "eve@examplebank" }],
      ...["PUT", "POST", "PATCH", "DELETE"].map((method): [string, string, unknown] => [method, group.path(`/members/${group.people.Anna}/upi`), { upi_id: "eve@examplebank" }]),
    ];
    for (const [method, path, body] of attempts) await ben.send(method, path, body);
    expect(await own(anna)).toBe(ID);
    expect((await payee(ben, group, "Anna")).data.upi_id).toBe(ID);
    // Dora has no account, so nobody can say where her money goes.
    expect((await payee(ben, group, "Dora")).data).toEqual(NONE);
    expect(await own(ben)).toBe("eve@examplebank");
  });

  test("not when signed out, nor with a copy of a sign-in that has ended", async () => {
    const anna = await newUser("Anna");
    await set(anna, ID);
    for (const [method, body] of [["GET"], ["PUT", { upi_id: "eve@examplebank" }], ["PUT", { upi_id: null }]] as [string, unknown?][])
      expect((await new Client().send(method, "/api/upi", body)).status).toBe(401);

    const thief = new Client();
    const { cookie } = readSession(anna);
    thief.cookies.set(cookie, anna.cookies.get(cookie)!);
    await anna.must("POST", "/auth/signout", { everywhere: true });
    expect((await set(thief, "eve@examplebank")).status).toBe(401);
    expect((await set(thief, null)).status).toBe(401);
    await anna.signIn();
    expect(await own(anna)).toBe(ID);
  });
});

describe("who can see it", () => {
  test("people who are in a group with them now, and nobody else", async () => {
    const { anna, ben, group } = await trip();
    await set(anna, ID);
    const cleo = await newUser("Cleo");
    await newGroup(cleo, { currency: "INR" });
    const outside = async (user: User) => {
      const reply = await payee(user, group, "Anna");
      expect([reply.status, reply.data]).toEqual([404, { error: "Group not found." }]);
    };
    await outside(cleo);
    expect((await payee(new Client(), group, "Anna")).status).toBe(401);
    expect((await payee(ben, group, "Anna")).data.upi_id).toBe(ID);

    await anna.must("PATCH", group.path(`/members/${group.people.Ben}`), { archived: true });
    await outside(ben);
    await anna.must("PATCH", group.path(`/members/${group.people.Ben}`), { archived: false });
    expect((await payee(ben, group, "Anna")).data.upi_id).toBe(ID);
  });

  test("not once they left the group, though it's still theirs", async () => {
    const { anna, ben, group } = await trip();
    await set(ben, "ben@examplebank");
    expect((await payee(anna, group, "Ben")).data.upi_id).toBe("ben@examplebank");
    await anna.must("PATCH", group.path(`/members/${group.people.Ben}`), { archived: true });
    expect((await payee(anna, group, "Ben")).data).toEqual(NONE);
    expect(await own(ben)).toBe("ben@examplebank");
  });

  test("not in a group with another currency", async () => {
    const { anna, ben, group } = await trip("EUR");
    await set(anna, ID);
    expect((await payee(ben, group, "Anna")).data).toEqual(NONE);
    await anna.must("PATCH", group.path("/settings"), { currency: "INR" });
    expect((await payee(ben, group, "Anna")).data.upi_id).toBe(ID);
  });

  test("it says so for a week after it was changed, but not after saving the same one again", async () => {
    const { anna, ben, group } = await trip();
    await set(anna, ID);
    await sql`update upi_ids set changed_at = now() - interval '7 days 1 minute' where user_id = ${await userId(anna.email)}`;
    expect((await payee(ben, group, "Anna")).data).toEqual({ upi_id: ID, recent: false });
    await set(anna, ID);
    expect((await payee(ben, group, "Anna")).data).toEqual({ upi_id: ID, recent: false });
    await set(anna, "new@examplebank");
    expect((await payee(ben, group, "Anna")).data).toEqual({ upi_id: "new@examplebank", recent: true });
  });
});

test("it's in nothing else that's sent or stored: the group, its export and activity, invites, links for picking, the list of groups", async () => {
  const { anna, ben, group } = await trip();
  await set(anna, ID);
  const { Anna, Ben } = group.people;
  const expenseId = await group.addItemized({ paidBy: Anna, items: [["Tea", 1000, [Ben]]] });
  const { link } = await anna.must("POST", group.path(`/expenses/${expenseId}/link`), {});
  await payee(ben, group, "Anna");
  await group.addPayment(Ben, Anna, 400);
  await set(anna, "anna2@examplebank");
  await set(anna, ID);

  const anyone = new Client();
  const cleo = await newUser("Cleo");
  const code = await group.inviteCode();
  const replies = await Promise.all([
    ...[anna, ben].flatMap((user) => ["/state", "/export", "/deleted", "/invite", `/expenses/${expenseId}/bill`].map((path) => user.send("GET", group.path(path)))),
    ben.send("GET", "/api/groups"),
    cleo.send("POST", "/api/join/check", { code }),
    cleo.send("GET", `/join/${code}`),
    anyone.send("POST", "/api/picks/open", { token: link.token }),
    anyone.send("GET", "/pick"),
  ]);
  for (const { status, text } of replies) {
    expect(status).toBe(200);
    expect(text).not.toContain("examplebank");
  }
  expect(JSON.stringify(await groupRows(group.id))).not.toContain("examplebank");
});
