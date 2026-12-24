import { expect, openTab, signInAs, stat, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

test("delete an expense and a payment, and restore both from the activity log", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  const { Anna, Ben, Cleo } = group.people;
  await group.addExpense({ paidBy: { [Anna]: 1500, [Cleo]: 500 }, among: [Ben], cents: 2000, description: "Lamp" });
  await group.addPayment(Ben, Anna, 400);
  const before = await group.state();
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await expect(stat(page, "Your balance")).toHaveText("+€11.00");

  await page.getByRole("button", { name: /Lamp/ }).click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  await details.getByRole("button", { name: "Delete" }).click();
  await expect(details.getByText("Delete this expense? You can restore it from Activity.")).toBeVisible();
  await details.getByRole("button", { name: "Delete" }).click();
  await expect(details).toBeHidden();
  await page.getByRole("button", { name: "Delete payment" }).click();
  await expect(page.getByText("You can restore it from Activity.")).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No expenses yet")).toBeVisible();
  await expect(stat(page, "Your balance")).toHaveText("Settled up");

  // Nobody has anything open, but the people on what was deleted can't be deleted themselves.
  await openTab(page, "People");
  await expect(page.getByRole("button", { name: "Archive Ben" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Delete Cleo" })).toHaveCount(0);

  await openTab(page, "Activity");
  const restore = page.getByRole("button", { name: "Restore" });
  await expect(restore).toHaveCount(2);
  await restore.last().click();
  await expect(page.getByText("Restored “Lamp” — €20.00")).toBeVisible();
  await expect(restore).toHaveCount(1);
  await expect(stat(page, "Your balance")).toHaveText("+€15.00");
  await restore.click();
  await expect(page.getByText("Restored payment: Ben → Anna €4.00")).toBeVisible();
  await expect(restore).toHaveCount(0);
  await expect(stat(page, "Your balance")).toHaveText("+€11.00");
  const after = await group.state();
  expect([after.expenses, after.payments]).toEqual([before.expenses, before.payments]);
});
