import { expect, holdNext, INTERCEPT, openSplit, openTab, signInAs, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

test("set a default split, use it for a new expense, and clear it", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  const { Anna, Ben, Cleo } = group.people;
  await group.addExpense({ paidBy: Anna, among: [Anna, Cleo], description: "Before" });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}#settings`);

  await expect(page.getByText("Equally between everyone")).toBeVisible();
  await page.getByRole("button", { name: "Set a default" }).click();
  // There's no amount yet to divide exactly.
  await expect(page.getByRole("button", { name: "Exact", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Percent", exact: true }).click();
  await page.getByLabel("Anna percent").fill("60");
  await page.getByRole("button", { name: "Save default" }).click();
  await expect(page.getByText("Percentages add up to 60%, they need to total 100%.")).toBeVisible();
  await page.getByLabel("Ben percent").fill("40");
  await page.getByRole("button", { name: "Save default" }).click();
  await expect(page.getByRole("button", { name: /^(Set a default|Change)$/ })).toBeFocused();
  await expect(page.getByText("Anna 60%, Ben 40%")).toBeVisible();

  // Someone who joins later isn't slipped into it.
  await anna.must("POST", group.path("/members"), { name: "Dan" });
  await page.reload();
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await openSplit(form);
  await expect(form.getByLabel("Anna percent")).toHaveValue("60");
  await expect(form.getByLabel("Ben percent")).toHaveValue("40");
  await expect(form.getByLabel("Cleo percent")).toHaveValue("");
  await expect(form.getByLabel("Dan percent")).toHaveValue("");
  await form.getByLabel("Description").fill("After");
  await form.getByLabel("Amount (EUR)").fill("10");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  const saved = (await group.state()).expenses.find((e) => e.description === "After")!;
  expect(Object.fromEntries(saved.splits.map((s) => [s.member_id, s.share_cents]))).toEqual({ [Anna]: 600, [Ben]: 400 });

  // Editing an older expense shows its own split.
  await openTab(page, "Expenses");
  await page.getByRole("button", { name: /Before/ }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: "Edit expense" });
  await openSplit(edit);
  await expect(edit.getByText("Split evenly between the selected people.")).toBeVisible();
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  const before = (await group.state()).expenses.find((e) => e.description === "Before")!;
  expect(before.splits.map((s) => s.member_id).toSorted()).toEqual([Anna, Cleo].toSorted());

  await openTab(page, "Settings");
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByText("Equally between everyone")).toBeVisible();
  expect((await group.state()).default_split).toBeNull();
});

test("tapping the kind of split that's already chosen keeps the numbers, and what's chosen is announced", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
  const { Anna, Ben } = group.people;
  const entries = [
    { member_id: Anna, value: 2 },
    { member_id: Ben, value: 1 },
  ];
  await anna.must("PATCH", group.path("/settings"), { default_split: { split_type: "shares", entries } });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await openSplit(form);
  await form.getByRole("button", { name: "Shares", exact: true, pressed: true }).click();
  await expect(form.getByLabel("Anna shares")).toHaveValue("2");

  await form.getByRole("button", { name: "Equally", exact: true, pressed: false }).click();
  await expect(form.getByRole("button", { name: "Equally", exact: true, pressed: true })).toBeVisible();
  await form.getByRole("button", { name: "Ben", exact: true, pressed: true }).click();
  await expect(form.getByRole("button", { name: "Ben", exact: true, pressed: false })).toBeVisible();
});

test("a default with someone who has left isn't used, and Settings says so", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  const { Anna, Ben } = group.people;
  const entries = [Anna, Ben].map((member_id) => ({ member_id, value: 1 }));
  await anna.must("PATCH", group.path("/settings"), { default_split: { split_type: "shares", entries } });
  await anna.must("PATCH", group.path(`/members/${Ben}`), { archived: true });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}#settings`);
  await expect(page.getByText("Not in use, because Ben is no longer in the group.")).toBeVisible();

  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await openSplit(form);
  await expect(form.getByText("Split evenly between the selected people.")).toBeVisible();
  await form.getByLabel("Description").fill("Lunch");
  await form.getByLabel("Amount (EUR)").fill("10");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).expenses[0].splits.map((s) => s.share_cents)).toEqual([500, 500]);

  // Deleted rather than archived: nothing is left of them, not even a name.
  await anna.must("DELETE", group.path(`/members/${Ben}`));
  await page.reload();
  await expect(page.getByText("Not in use, because someone is no longer in the group.")).toBeVisible();
});

test.describe("a slow save", () => {
  test.use(INTERCEPT);

  test("closes only the editor it came from, and leaves the focus where it is by then", async ({ page }) => {
    const anna = await newUser("Anna");
    const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}#settings`);
    const save = page.getByRole("button", { name: "Save default" });
    let release = await holdNext(page, "PATCH", "/settings");
    await page.getByRole("button", { name: "Set a default" }).click();
    await save.click();
    await page.getByLabel("Group name").focus();
    await release();
    await expect(save).toBeHidden();
    await expect(page.getByLabel("Group name")).toBeFocused();

    // Cancelled and opened again before the first save is done.
    release = await holdNext(page, "PATCH", "/settings");
    await page.getByRole("button", { name: "Change", exact: true }).click();
    await save.click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Change", exact: true }).click();
    await page.getByRole("button", { name: "Shares", exact: true }).click();
    await release();
    await expect(save).toBeEnabled();
    await expect(page.getByRole("button", { name: "Shares", exact: true })).toBeFocused();
  });
});
