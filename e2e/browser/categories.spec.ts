import { expect, holdNext, INTERCEPT, openFilters, openTab, signInAs, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

test("add a category, file an expense under it, rename it, and remove it", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
  await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Bread" });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}#categories`);

  await page.getByRole("button", { name: "Add category" }).click();
  await page.getByLabel("Category name").fill("food & drink");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("There's already a category called “food & drink”.")).toBeVisible();
  await page.getByLabel("Category name").fill("Pets");
  await page.getByRole("button", { name: "pet", exact: true }).click();
  await page.getByRole("button", { name: "Pink" }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Pets" })).toBeVisible();
  // The editor is gone, and the keyboard is back at what opened it.
  await expect(page.getByRole("button", { name: "Add category" })).toBeFocused();
  expect((await group.state()).categories.at(-1)).toMatchObject({ label: "Pets", icon: "pet", color: "#ec4899" });

  // Usable straight away.
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Cat food");
  await form.getByLabel("Amount (EUR)").fill("10");
  await form.getByLabel("Category").selectOption("Pets");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();

  await page.getByRole("button", { name: "Edit Pets" }).click();
  await page.getByLabel("Category name").fill("Animals");
  await page.getByRole("button", { name: "Save category" }).click();
  await expect(page.getByRole("button", { name: "Edit Animals" })).toBeFocused();

  // The list's filter, the details and the chart all follow.
  await openTab(page, "Expenses");
  await openFilters(page);
  await page.getByLabel("Filter by category").selectOption("Animals");
  await expect(page.getByRole("button", { name: /Bread/ })).toBeHidden();
  await page.getByRole("button", { name: /Cat food/ }).click();
  await expect(page.getByRole("dialog", { name: "Expense details" })).toContainText("Animals ·");
  await page.getByRole("button", { name: "Close" }).click();
  await openTab(page, "Insights");
  await expect(page.getByRole("listitem").filter({ hasText: "Animals" })).toContainText("€10.00");

  await openTab(page, "Categories");
  await expect(page.getByRole("button", { name: "Remove General" })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove Animals" }).click();
  await page.getByRole("button", { name: "Keep" }).click();
  await expect(page.getByRole("button", { name: "Remove Animals" })).toBeFocused();
  await page.getByRole("button", { name: "Remove Animals" }).click();
  await expect(page.getByText("1 expense will move to “General”.")).toBeVisible();
  expect((await group.state()).categories).toHaveLength(12);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Animals" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Categories" })).toBeFocused();
  expect((await group.state()).expenses.find((e) => e.description === "Cat food")!.category).toBe("general");
  await openTab(page, "Expenses");
  await page.getByRole("button", { name: /Cat food/ }).click();
  await expect(page.getByRole("dialog", { name: "Expense details" })).toContainText("General ·");
});

test.describe("a slow save", () => {
  test.use(INTERCEPT);

  test("doesn't close the category that was opened since", async ({ page }) => {
    const anna = await newUser("Anna");
    const group = await newGroup(anna, { name: "Flat", currency: "EUR" });
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}#categories`);
    const release = await holdNext(page, "PATCH", "/categories/food");
    await page.getByRole("button", { name: "Edit Food & drink" }).click();
    await page.getByLabel("Category name").fill("Meals");
    await page.getByRole("button", { name: "Save category" }).click();
    await page.getByRole("button", { name: "Edit Groceries" }).click();
    await release();
    await expect(page.getByRole("button", { name: "Edit Meals" })).toBeVisible();
    await expect(page.getByLabel("Category name")).toHaveValue("Groceries");
    await expect(page.getByLabel("Category name")).toBeFocused();
  });

  test("leaves the focus where it is by then", async ({ page }) => {
    const anna = await newUser("Anna");
    const group = await newGroup(anna, { name: "Flat", currency: "EUR" });
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}#categories`);
    const release = await holdNext(page, "DELETE", "/categories/food");
    await page.getByRole("button", { name: "Remove Food & drink" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("button", { name: "Edit Groceries" }).focus();
    await release();
    await expect(page.getByRole("button", { name: "Edit Food & drink" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit Groceries" })).toBeFocused();
  });
});
