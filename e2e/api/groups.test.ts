import { describe, expect, test } from "bun:test";
import { Client } from "../support/client";
import { newGroup, newUser, PASSCODE } from "../support/fixtures";

const details = { name: "Flat", currency: "INR", member_name: "Anna" };

describe("creating a group", () => {
  test("the first one needs the passcode", async () => {
    const anna = await newUser("Anna");
    expect(await anna.must("GET", "/api/groups")).toMatchObject({ groups: [], create: "passcode" });
    for (const passcode of [undefined, "", "nope", ` ${PASSCODE}`, 42]) {
      expect((await anna.send("POST", "/api/groups", { ...details, passcode })).status, `passcode ${passcode}`).toBe(403);
    }
    expect((await anna.must("GET", "/api/groups")).groups).toEqual([]);

    const { id } = await anna.must("POST", "/api/groups", { ...details, passcode: PASSCODE });
    expect(await anna.must("GET", "/api/groups")).toMatchObject({
      groups: [{ id, name: "Flat", currency: "INR", member_count: 1, net_cents: 0 }],
      create: "open",
    });
  });

  test("someone already in a group can create more without it", async () => {
    const anna = await newUser("Anna");
    await newGroup(anna);
    await anna.must("POST", "/api/groups", { ...details, name: "Second" });
    expect((await anna.must("GET", "/api/groups")).groups).toHaveLength(2);
  });

  test("being archived everywhere brings the passcode back", async () => {
    const [anna, dan] = await Promise.all([newUser("Anna"), newUser("Dan")]);
    const group = await newGroup(anna, { people: ["Dan"] });
    await group.join(dan, "Dan");
    expect((await dan.must("GET", "/api/groups")).create).toBe("open");

    await anna.must("PATCH", group.path(`/members/${group.people.Dan}`), { archived: true });
    expect(await dan.must("GET", "/api/groups")).toMatchObject({ groups: [], create: "passcode" });
    expect((await dan.send("POST", "/api/groups", details)).status).toBe(403);
  });

  test("signed out, neither listing nor creating works", async () => {
    expect((await new Client().send("GET", "/api/groups")).status).toBe(401);
    expect((await new Client().send("POST", "/api/groups", { ...details, passcode: PASSCODE })).status).toBe(401);
  });

  test("unknown currencies are refused", async () => {
    const anna = await newUser("Anna");
    expect((await anna.send("POST", "/api/groups", { ...details, currency: "XXX", passcode: PASSCODE })).status).toBe(400);
  });
});

test("settings change only their own group, and name who did it", async () => {
  const anna = await newUser("Anna");
  const [one, two] = [await newGroup(anna, { name: "One" }), await newGroup(anna, { name: "Two" })];
  await anna.must("PATCH", one.path("/settings"), { group_name: "Renamed", currency: "JPY", simplify_debts: false });

  const state = await one.state();
  expect(state.settings).toEqual({ group_name: "Renamed", currency: "JPY", simplify_debts: false });
  expect(state.activity[0]).toMatchObject({ kind: "settings_updated", actor_name: "Anna" });
  expect((await two.state()).settings).toEqual({ group_name: "Two", currency: "USD", simplify_debts: true });
});
