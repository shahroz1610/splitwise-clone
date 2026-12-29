import { createClient } from "@supabase/supabase-js";
import { deletePayment, expect, expectBalance, openPerson, openTab, signInAs, test } from "../support/browser";
import { expense, newGroup, newUser, stack } from "../support/fixtures";

test("delete an expense and a payment, and restore both from the activity log", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  const { Anna, Ben, Cleo } = group.people;
  await group.addExpense({ paidBy: { [Anna]: 1500, [Cleo]: 500 }, among: [Ben], cents: 2000, description: "Lamp" });
  await group.addPayment(Ben, Anna, 400);
  const before = await group.state();
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await expectBalance(page, "You are owed", "€11.00");

  await page.getByRole("button", { name: /Lamp/ }).click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  await details.getByRole("button", { name: "Delete" }).click();
  await expect(details.getByText("Delete this expense? You can restore it under Group, in Deleted items.")).toBeVisible();
  await details.getByRole("button", { name: "Delete" }).click();
  await expect(details).toBeHidden();
  await deletePayment(page, "Ben paid you");
  await expect(page.getByText("No expenses yet")).toBeVisible();
  await expectBalance(page, "You're settled up");

  // Nobody has anything open, but the people on what was deleted can't be deleted themselves.
  await openTab(page, "People");
  await openPerson(page, "Ben");
  await openPerson(page, "Cleo");
  for (const name of ["Archive Ben", "Archive Cleo"]) await expect(page.getByRole("button", { name })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Delete Cleo" })).toHaveCount(0);

  await openTab(page, "Activity");
  const restore = page.getByRole("button", { name: "Restore" });
  await expect(restore).toHaveCount(2);
  await restore.last().click();
  await expect(page.getByText("Restored “Lamp” — €20.00")).toBeVisible();
  await expect(restore).toHaveCount(1);
  await openTab(page, "Expenses");
  await expectBalance(page, "You are owed", "€15.00");
  await openTab(page, "Activity");
  await restore.click();
  await expect(page.getByText("Restored payment: Ben → Anna €4.00")).toBeVisible();
  await expect(restore).toHaveCount(0);
  await openTab(page, "Expenses");
  await expectBalance(page, "You are owed", "€11.00");
  const after = await group.state();
  expect([after.expenses, after.payments]).toEqual([before.expenses, before.payments]);
});

test("restore something deleted so long ago that it's no longer in the list of changes", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", people: ["Ben"] });
  const { Anna, Ben } = group.people;
  await anna.must("DELETE", group.path(`/expenses/${await group.addExpense({ paidBy: Anna, among: [Ben], description: "Old lamp" })}`));
  // Straight into the database, because one by one it would take a while.
  const db = createClient(stack.apiUrl, stack.serviceRoleKey, { auth: { persistSession: false } });
  const later = Array.from({ length: 200 }, (_, i) => ({ id: crypto.randomUUID(), at: new Date(Date.now() + i).toISOString() }));
  await db
    .from("payments")
    .insert(later.map(({ id, at }) => ({ id, group_id: group.id, from_member: Ben, to_member: Anna, amount_cents: 1, payment_date: "2024-01-01", deleted_at: at })))
    .throwOnError();
  await db
    .from("activity")
    .insert(later.map(({ id, at }) => ({ group_id: group.id, kind: "payment_deleted", message: "Deleted payment", payment_id: id, created_at: at })))
    .throwOnError();
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await openTab(page, "Activity");
  const restore = page.getByRole("button", { name: "Restore" });
  await expect(restore).toHaveCount(200);
  await expect(page.getByText(/Old lamp/)).toHaveCount(0);

  await page.getByRole("button", { name: "Deleted items" }).click();
  await expect(restore).toHaveCount(100);
  const more = page.getByRole("button", { name: "Show more" });
  await more.click();
  await expect(restore).toHaveCount(200);
  await more.click();
  await expect(restore).toHaveCount(201);
  await expect(more).toHaveCount(0);
  await restore.last().click();
  await expect(restore).toHaveCount(200);
  await expect(page.getByText(/Old lamp/)).toHaveCount(0);
  await page.getByRole("button", { name: "All changes" }).click();
  await expect(page.getByText("Restored “Old lamp” — $10.00")).toBeVisible();
  await openTab(page, "Expenses");
  await expectBalance(page, "You are owed", "$10.00");
});

test("a list of deleted items that's out of date is loaded again, so that the newest entry is there", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", people: ["Ben"] });
  const { Anna, Ben } = group.people;
  const id = await group.addExpense({ paidBy: Anna, among: [Ben], description: "Lamp" });
  await anna.must("DELETE", group.path(`/expenses/${id}`));
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await openTab(page, "Activity");
  await page.getByRole("button", { name: "Deleted items" }).click();
  await expect(page.getByText("Deleted “Lamp” — $10.00")).toBeVisible();

  // Someone else restores it, changes it and deletes it again.
  await anna.must("POST", group.path(`/activity/${(await group.state()).activity[0].id}/restore`));
  await anna.must("PUT", group.path(`/expenses/${id}`), expense({ paidBy: Anna, among: [Ben], cents: 2500, description: "Better lamp" }));
  await anna.must("DELETE", group.path(`/expenses/${id}`));
  const restore = page.getByRole("button", { name: "Restore" });
  await restore.click();
  await expect(page.getByText(/restored and deleted again since then/)).toBeVisible();
  await expect(page.getByText("Deleted “Better lamp” — $25.00")).toBeVisible();
  await expect(page.getByText("Deleted “Lamp” — $10.00")).toHaveCount(0);
  await restore.click();
  await expect(page.getByText("Nothing to restore")).toBeVisible();
  await expect(page.getByText(/since then/)).toHaveCount(0);
  expect((await group.state()).expenses).toMatchObject([{ description: "Better lamp" }]);
});
