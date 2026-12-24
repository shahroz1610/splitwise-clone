import { expect, test } from "bun:test";
import { newGroup, newUser } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben", "Zed"] });
  const patch = (name: string, body: unknown) => anna.send("PATCH", group.path(`/members/${group.people[name]}`), body);
  const remove = (name: string) => anna.send("DELETE", group.path(`/members/${group.people[name]}`));
  return { anna, group, p: group.people, patch, remove };
}

test("people with an open balance can't be archived until they settle up", async () => {
  const { group, p, patch } = await flat();
  await group.addExpense({ paidBy: p.Anna, among: [p.Anna, p.Ben], cents: 1000 });
  expect((await patch("Ben", { archived: true })).status).toBe(409);
  await group.addPayment(p.Ben, p.Anna, 500);
  expect((await patch("Ben", { archived: true })).status).toBe(200);
  expect((await group.state()).members.find((m) => m.id === p.Ben)!.archived).toBe(true);
});

test("people with history can't be deleted, people without can", async () => {
  const { group, p, remove } = await flat();
  await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
  expect((await remove("Ben")).status).toBe(409);
  expect((await remove("Zed")).status).toBe(200);
  expect((await group.state()).members.map((m) => m.name)).toEqual(["Anna", "Ben"]);
});

test("having paid part of an expense is history too", async () => {
  const { group, p, remove } = await flat();
  await group.addExpense({ paidBy: { [p.Anna]: 900, [p.Ben]: 100 }, among: [p.Anna] });
  expect((await remove("Ben")).status).toBe(409);
});

test("you can't remove yourself", async () => {
  const { group, patch, remove } = await flat();
  expect((await remove("Anna")).status).toBe(409);
  expect((await patch("Anna", { archived: true })).status).toBe(409);
  expect((await group.state()).viewer.member_id).toBe(group.people.Anna);
});

test("names are unique in a group, whatever the case", async () => {
  const { anna, group, patch } = await flat();
  expect((await anna.send("POST", group.path("/members"), { name: "bEN" })).status).toBe(409);
  expect((await patch("Zed", { name: "BEN" })).status).toBe(409);
  expect((await patch("Zed", { name: "Zoe" })).status).toBe(200);
  // The same name in another group is a different person.
  await newGroup(anna, { people: ["Ben"] });
});
