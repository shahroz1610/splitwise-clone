import { describe, expect, test } from "bun:test";
import { MAX_CATEGORIES } from "../../src/lib/categories";
import { sql, untilWaitingFor } from "../support/database";
import { expense, NO_SUCH_ID, newGroup, newUser } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben"] });
  const add = async (label: string): Promise<string> => (await anna.must("POST", group.path("/categories"), { label })).id;
  const file = (category: unknown) => anna.send("POST", group.path("/expenses"), { ...expense({ paidBy: group.people.Anna, among: [group.people.Ben] }), category });
  return { anna, group, add, file };
}

const STARTING = "general food groceries rent utilities transport travel entertainment shopping health gifts".split(" ");

test("every group starts with the same eleven", async () => {
  const { group } = await flat();
  const { categories } = await group.state();
  expect(categories.map((c) => c.id)).toEqual(STARTING);
  expect(categories[1]).toEqual({ id: "food", label: "Food & drink", icon: "utensils", color: "#f59e0b" });
});

test("can be added, used, renamed and removed, and each is logged", async () => {
  const { anna, group, file } = await flat();
  const { id } = await anna.must("POST", group.path("/categories"), { label: "  Pets ", icon: "pet", color: "#ec4899" });
  expect((await group.state()).categories.at(-1)).toEqual({ id, label: "Pets", icon: "pet", color: "#ec4899" });
  expect((await file(id)).status).toBe(200);
  await file(id);
  await file("food");

  await anna.must("PATCH", group.path(`/categories/${id}`), { label: "Animals" });
  await anna.must("PATCH", group.path(`/categories/${id}`), { icon: "tag" });
  expect((await group.state()).categories.at(-1)).toEqual({ id, label: "Animals", icon: "tag", color: "#ec4899" });
  expect((await anna.send("GET", group.path("/export"))).text).toContain(",Animals,");

  expect(await anna.must("DELETE", group.path(`/categories/${id}`))).toEqual({ moved: 2 });
  const { categories, expenses, activity } = await group.state();
  expect(categories.map((c) => c.id)).toEqual(STARTING);
  expect(expenses.map((e) => e.category).toSorted()).toEqual(["food", "general", "general"]);
  expect(activity.filter((a) => a.kind.startsWith("category")).map((a) => [a.kind, a.message, a.actor_name])).toEqual([
    ["category_deleted", "Removed the category “Animals” and moved 2 expenses to “General”", "Anna"],
    ["category_updated", "Changed how the category “Animals” looks", "Anna"],
    ["category_updated", "Renamed the category “Pets” to “Animals”", "Anna"],
    ["category_added", "Added the category “Pets”", "Anna"],
  ]);
  expect((await anna.send("DELETE", group.path(`/categories/${id}`))).status).toBe(404);
});

test("renaming a category someone else is just removing is a 404, and isn't logged", async () => {
  const { anna, group } = await flat();
  const renaming = await sql.begin(async (tx) => {
    await tx`select remove_category(${group.id}, 'food', 'Ben')`;
    // It still finds the category, then has to wait to change it.
    const reply = anna.send("PATCH", group.path("/categories/food"), { label: "Meals" });
    await untilWaitingFor(tx);
    return { reply };
  });
  expect((await renaming.reply).status).toBe(404);
  expect((await group.state()).activity[0].kind).toBe("category_deleted");
});

test("General can be renamed but not removed", async () => {
  const { anna, group } = await flat();
  await anna.must("PATCH", group.path("/categories/general"), { label: "Misc" });
  expect((await anna.send("DELETE", group.path("/categories/general"))).status).toBe(409);
  expect((await group.state()).categories[0]).toMatchObject({ id: "general", label: "Misc" });
  await anna.must("DELETE", group.path("/categories/gifts"));
  expect((await group.state()).activity[0].message).toBe("Removed the category “Gifts”");
});

describe("what's refused", () => {
  test("a name that's missing, too long or taken, whatever the case", async () => {
    const { anna, group, add } = await flat();
    const id = await add("Pets");
    for (const [label, status] of [
      ["", 400],
      ["  ", 400],
      [undefined, 400],
      [5, 400],
      ["x".repeat(41), 400],
      [" pETS ", 409],
      ["FOOD & DRINK", 409],
    ] as const) {
      expect((await anna.send("POST", group.path("/categories"), { label })).status, `add ${label}`).toBe(status);
    }
    for (const [label, status] of [
      ["", 400],
      ["x".repeat(41), 400],
      ["food & drink", 409],
    ] as const) {
      expect((await anna.send("PATCH", group.path(`/categories/${id}`), { label })).status, `rename to ${label}`).toBe(status);
    }
    // Its own name in another case is fine, and so is a name another group uses.
    await anna.must("PATCH", group.path(`/categories/${id}`), { label: "PETS" });
    await add("x".repeat(40));
    await anna.must("POST", (await newGroup(anna)).path("/categories"), { label: "Pets" });
  });

  test("icons and colours that aren't on the list", async () => {
    const { anna, group } = await flat();
    for (const extra of [{ icon: "nope" }, { icon: "constructor" }, { icon: 1 }, { color: "red" }, { color: "url(//x)" }, { color: "constructor" }]) {
      expect((await anna.send("POST", group.path("/categories"), { label: "Pets", ...extra })).status, JSON.stringify(extra)).toBe(400);
      expect((await anna.send("PATCH", group.path("/categories/food"), extra)).status, JSON.stringify(extra)).toBe(400);
    }
    expect((await group.state()).categories).toHaveLength(11);
  });

  test("more than a group can have", async () => {
    const { anna, group } = await flat();
    await sql`insert into categories (group_id, label, icon, color, position) select ${group.id}, 'Extra ' || i, 'tag', '#71717a', 100 + i from generate_series(1, ${MAX_CATEGORIES - 12}::int) i`;
    await anna.must("POST", group.path("/categories"), { label: "Last" });
    expect((await anna.send("POST", group.path("/categories"), { label: "One more" })).status).toBe(409);
    const { categories } = await group.state();
    expect(categories).toHaveLength(MAX_CATEGORIES);
    expect(categories.at(-1)!.label).toBe("Last");
  });

  test.each([NO_SUCH_ID, "nope", "%00", "a%20b"])("changing the missing category %s", async (id) => {
    const { anna, group } = await flat();
    expect((await anna.send("PATCH", group.path(`/categories/${id}`), { label: "New" })).status).toBe(404);
    expect((await anna.send("DELETE", group.path(`/categories/${id}`))).status).toBe(404);
  });
});

test("an expense with a category the group doesn't have is filed under General", async () => {
  const { anna, group, add, file } = await flat();
  const removed = await add("Pets");
  await anna.must("DELETE", group.path(`/categories/${removed}`));
  const elsewhere = (await anna.must("POST", (await newGroup(anna)).path("/categories"), { label: "Theirs" })).id;
  for (const category of [removed, elsewhere, NO_SUCH_ID, "nope", "", "\u0000", "x".repeat(5000), 7, null, undefined, { a: 1 }]) {
    const reply = await file(category);
    expect(reply.status, `${JSON.stringify(category)}: ${reply.text}`).toBe(200);
  }
  expect(new Set((await group.state()).expenses.map((e) => e.category))).toEqual(new Set(["general"]));
});
