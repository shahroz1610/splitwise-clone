import { expect, test } from "bun:test";
import { sql } from "../support/database";
import { NO_SUCH_ID, newGroup, newUser } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  const set = (default_split: unknown) => anna.send("PATCH", group.path("/settings"), { default_split });
  return { anna, group, p: group.people, set };
}
const split = (split_type: unknown, values: Record<string, unknown>) => ({ split_type, entries: Object.entries(values).map(([member_id, value]) => ({ member_id, value })) });

test("can be set, replaced and cleared, and each is logged", async () => {
  const { group, p, set } = await flat();
  expect((await group.state()).default_split).toBeNull();
  for (const [sent, stored, message] of [
    [
      split("percent", { [p.Anna]: 66.667, [p.Ben]: 33.333, [p.Cleo]: 0 }),
      split("percent", { [p.Anna]: 66.667, [p.Ben]: 33.333 }),
      "Set the default split to Anna 66.667%, Ben 33.333%",
    ],
    [split("shares", { [p.Ben]: 1, [p.Cleo]: 2.5 }), split("shares", { [p.Ben]: 1, [p.Cleo]: 2.5 }), "Set the default split to Ben 1 share, Cleo 2.5 shares"],
    [split("equal", { [p.Anna]: 5, [p.Cleo]: 0 }), split("equal", { [p.Anna]: 0, [p.Cleo]: 0 }), "Set the default split to equally between Anna and Cleo"],
    [null, null, "Cleared the default split"],
  ] as const) {
    expect((await set(sent)).status, message).toBe(200);
    const { default_split, activity } = await group.state();
    expect(default_split).toEqual(stored as typeof default_split);
    expect(activity[0]).toMatchObject({ kind: "settings_updated", actor_name: "Anna", message });
  }
});

test("leaves the other settings, expenses and later members alone", async () => {
  const { anna, group, p, set } = await flat();
  await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
  const before = await group.state();
  await set(split("equal", { [p.Anna]: 0, [p.Ben]: 0 }));
  await anna.must("POST", group.path("/members"), { name: "Dan" });
  await anna.must("PATCH", group.path("/settings"), { currency: "EUR" });
  const after = await group.state();
  expect(after.expenses).toEqual(before.expenses);
  expect(after.settings).toEqual({ ...before.settings, currency: "EUR" });
  expect(after.default_split!.entries.map((e) => e.member_id)).toEqual([p.Anna, p.Ben]);
});

test("a split that couldn't be used is refused", async () => {
  const { anna, group, p, set } = await flat();
  await anna.must("PATCH", group.path(`/members/${p.Cleo}`), { archived: true });
  const usual = split("shares", { [p.Anna]: 1 });
  await set(usual);
  for (const bad of [
    split("exact", { [p.Anna]: 100 }),
    split("nope", { [p.Anna]: 1 }),
    split("percent", { [p.Anna]: 60, [p.Ben]: 30 }),
    split("percent", { [p.Anna]: 110, [p.Ben]: -10 }),
    split("percent", { [p.Anna]: "abc" }),
    split("shares", { [p.Anna]: 0 }),
    split("equal", {}),
    split("equal", { [p.Anna]: 0, [p.Cleo]: 0 }),
    split("equal", { [NO_SUCH_ID]: 0 }),
    { split_type: "equal", entries: [{ member_id: p.Anna }, { member_id: p.Anna }] },
    { split_type: "equal", entries: [null] },
    { split_type: "equal", entries: "everyone" },
    { split_type: "equal" },
    [],
    "equal",
    false,
  ]) {
    expect((await set(bad)).status, JSON.stringify(bad)).toBe(400);
  }
  expect((await group.state()).default_split).toEqual(usual as never);
});

test("the database refuses something that isn't a split", async () => {
  const { group } = await flat();
  for (const bad of ['"equal"', "[]", "{}", '{"split_type":"exact","entries":[]}', '{"split_type":"equal"}', '{"split_type":"equal","entries":{}}']) {
    const update = sql`update groups set default_split = ${bad}::text::jsonb where id = ${group.id}`.execute();
    await expect(update, bad).rejects.toThrow("groups_default_split_check");
  }
});
