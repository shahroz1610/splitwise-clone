import { describe, expect, test } from "bun:test";
import { Client } from "../support/client";
import { sql, userId } from "../support/database";
import { newGroup, newUser, type User } from "../support/fixtures";

const check = (user: Client, code: unknown) => user.send("POST", "/api/join/check", { code });
const join = (user: User, code: string, as: { name: string } | { member_id: string }) => user.send("POST", "/api/join", { code, ...as });

async function invited(guestName = "Cara") {
  const [anna, guest] = await Promise.all([newUser("Anna"), newUser(guestName)]);
  const group = await newGroup(anna, { name: "Flat", people: ["Ann", "Bea"] });
  return { anna, guest, group, code: await group.inviteCode() };
}

describe("opening an invite", () => {
  test("shows the group's name and only the people nobody has claimed", async () => {
    const { guest, group, code } = await invited();
    expect(code).toMatch(/^[0-9a-f]{32}$/);
    const reply = await check(guest, code);
    expect(reply.data).toMatchObject({ status: "open", group_name: "Flat" });
    expect(reply.data.members.map((m: { id: string }) => m.id)).toEqual([group.people.Ann, group.people.Bea]);
  });

  test("needs a signed-in account", async () => {
    const { code } = await invited();
    expect((await check(new Client(), code)).status).toBe(401);
  });

  test("answers unknown and malformed codes the same way", async () => {
    const guest = await newUser("Cara");
    const unknown = await check(guest, "0".repeat(32));
    expect(unknown.status).toBe(404);
    for (const code of ["zz", "", null, 7, "%", "0".repeat(33)]) expect(await check(guest, code)).toMatchObject({ status: 404, text: unknown.text });
  });
});

describe("joining", () => {
  test("by claiming a person gives access as that person", async () => {
    const { guest, group, code } = await invited();
    expect((await join(guest, code, { member_id: group.people.Ann })).data).toEqual({ group_id: group.id });
    const state = await group.state(guest);
    expect(state.viewer).toMatchObject({ member_id: group.people.Ann, email: guest.email });
    expect(state.members).toHaveLength(3);
    // Opening the link again leads to the group.
    expect((await check(guest, code)).data).toEqual({ status: "member", group_id: group.id });
  });

  test("as someone new adds a person", async () => {
    const { guest, group, code } = await invited();
    expect((await join(guest, code, { name: "Cara" })).status).toBe(200);
    const { members, viewer } = await group.state(guest);
    expect(members.find((m) => m.id === viewer.member_id)).toMatchObject({ name: "Cara", linked: true });
    expect(members).toHaveLength(4);
  });

  test("can't take someone who has joined, is in another group, or has the same name", async () => {
    const { guest, group, code } = await invited();
    const other = await newGroup(await newUser("Olivia"), { people: ["Oscar"] });
    expect((await join(guest, code, { member_id: group.people.Anna })).status).toBe(409);
    expect((await join(guest, code, { member_id: other.people.Oscar })).status).toBe(409);
    expect((await join(guest, code, { name: "aNNa" })).status).toBe(409);
    expect((await check(guest, code)).data.status).toBe("open");
  });

  test("works once per account", async () => {
    const { guest, group, code } = await invited();
    await group.join(guest, "Ann");
    expect((await join(guest, code, { name: "Again" })).status).toBe(409);
    expect((await join(guest, code, { member_id: group.people.Bea })).status).toBe(409);
  });

  test("five times at once still adds one person", async () => {
    const { guest, group, code } = await invited();
    const replies = await Promise.all([1, 2, 3, 4, 5].map((i) => join(guest, code, { name: `Cara ${i}` })));
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    const rows = await sql`select id from members where group_id = ${group.id} and auth_user_id = ${await userId(guest.email)}`;
    expect(rows).toHaveLength(1);
  });
});

describe("archived members", () => {
  test("lose access and can't rejoin by link until they're restored", async () => {
    const { anna, guest, group, code } = await invited();
    await group.join(guest, "Ann");
    const member = group.path(`/members/${group.people.Ann}`);
    await anna.must("PATCH", member, { archived: true });

    expect((await guest.send("GET", group.path("/state"))).status).toBe(404);
    expect((await check(guest, code)).data).toMatchObject({ status: "removed", group_name: "Flat" });
    for (const as of [{ name: "Someone else" }, { member_id: group.people.Ann }, { member_id: group.people.Bea }]) {
      expect((await join(guest, code, as)).status).toBe(403);
    }

    await anna.must("PATCH", member, { archived: false });
    expect((await group.state(guest)).viewer.member_id).toBe(group.people.Ann);
  });

  test("can't rejoin with a new link either", async () => {
    const { anna, guest, group } = await invited();
    await group.join(guest, "Ann");
    await anna.must("PATCH", group.path(`/members/${group.people.Ann}`), { archived: true });
    const { invite_code } = await anna.must("POST", group.path("/invite"), {});
    expect((await join(guest, invite_code, { name: "Cara" })).status).toBe(403);
  });
});

describe("replacing the link", () => {
  test("any member can, and it stops the old one", async () => {
    const { guest, group, code } = await invited();
    await group.join(guest, "Ann");
    const { invite_code: fresh } = await guest.must("POST", group.path("/invite"), {});
    expect(fresh).toMatch(/^[0-9a-f]{32}$/);
    expect(fresh).not.toBe(code);
    expect(await group.inviteCode()).toBe(fresh);

    const late = await newUser("Dan");
    expect((await check(late, code)).status).toBe(404);
    expect((await join(late, code, { name: "Dan" })).status).toBe(404);
    expect((await join(late, fresh, { name: "Dan" })).status).toBe(200);
  });

  test("doesn't write either code to the activity feed", async () => {
    const { anna, group, code } = await invited();
    const { invite_code: fresh } = await anna.must("POST", group.path("/invite"), {});
    const activity = JSON.stringify((await group.state()).activity);
    expect(activity).toContain("invite link");
    expect(activity).not.toContain(code);
    expect(activity).not.toContain(fresh);
  });
});
