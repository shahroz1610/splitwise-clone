import { editPayment, expect, expectBalance, expectPaid, expectShare, INTERCEPT, openFilters, openMore, openSplit, openTab, signInAs, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

async function flat(people = ["Ben"]) {
  const anna = await newUser("Anna");
  return { anna, group: await newGroup(anna, { name: "Flat", currency: "EUR", people }) };
}

test("add, edit and delete an expense", async ({ page }) => {
  const { anna, group } = await flat();
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  const main = page.getByRole("main");

  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Corner shop");
  await form.getByLabel("Amount (EUR)").fill("20,50");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  await expect(main.getByRole("button", { name: /Corner shop/ })).toContainText("€20.50");
  await expectBalance(page, "You are owed", "€10.25");

  await main.getByRole("button", { name: /Corner shop/ }).click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  await expect(details).toContainText("You lent €10.25");
  await expectShare(details, "Ben €10.25");
  await details.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: "Edit expense" });
  await expect(edit.getByLabel("Amount (EUR)")).toHaveValue("20.50");
  await edit.getByLabel("Description").fill("Big shop");
  await edit.getByLabel("Amount (EUR)").fill("1.250,00");
  await openSplit(edit);
  await edit.getByRole("button", { name: "Exact", exact: true }).click();
  await edit.getByLabel("Anna exact").fill("250");
  await edit.getByLabel("Ben exact").fill("1.000,00");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(main.getByRole("button", { name: /Big shop/ })).toContainText("€1,250.00");
  await expectBalance(page, "You are owed", "€1,000.00");
  await expect(main.getByText("Corner shop")).toHaveCount(0);

  await main.getByRole("button", { name: /Big shop/ }).click();
  await details.getByRole("button", { name: "Delete" }).click();
  await details.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No expenses yet")).toBeVisible();
  await expectBalance(page, "You're settled up");
});

test("an amount that could be read two ways is refused until it's clear", async ({ page }) => {
  const { anna, group } = await flat();
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);

  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Lamp");
  await form.getByLabel("Amount (EUR)").fill("12.500");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Type 12500 or 12.50.")).toBeVisible();
  // The same in a split.
  await form.getByLabel("Amount (EUR)").fill("12.50");
  await openSplit(form);
  await form.getByRole("button", { name: "Exact", exact: true }).click();
  await form.getByLabel("Anna exact").fill("12.500");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Type 12500 or 12.50.")).toBeVisible();
  expect((await group.state()).expenses).toEqual([]);

  await form.getByLabel("Anna exact").fill("12,50");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).expenses).toMatchObject([{ amount_cents: 1250 }]);
});

test("sums can be typed as amounts, with buttons for the signs a phone keypad lacks", async ({ page }) => {
  const { anna, group } = await flat();
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Market");
  await openSplit(form);
  await expect(form.getByRole("button", { name: "Plus" })).toBeHidden();

  // Only digits from the keyboard, as on a phone. The buttons type at the cursor and leave the field focused.
  const amount = form.getByLabel("Amount (EUR)");
  await amount.tap();
  await expect(amount).toHaveAttribute("inputmode", "decimal");
  await page.keyboard.type("12,50");
  await form.getByRole("button", { name: "Plus" }).tap();
  await expect(form.getByText("That sum isn't finished yet.")).toBeVisible();
  await page.keyboard.type("8");
  await form.getByRole("button", { name: "Times" }).tap();
  await page.keyboard.type("2");
  await expect(amount).toHaveValue("12,50+8×2");
  await expect(form.getByText("= €28.50")).toBeVisible();
  await page.keyboard.press("Home");
  await form.getByRole("button", { name: "Open bracket" }).tap();
  await page.keyboard.type("1");
  await expect(amount).toHaveValue("(112,50+8×2");

  await amount.fill("12.500 + 8");
  await form.getByRole("button", { name: "Save" }).tap();
  await expect(form.getByText("Type 12500 or 12.5000.")).toHaveCount(2);
  await amount.fill("12,50 + 8 * 2");
  await form.getByRole("button", { name: "Exact", exact: true }).tap();
  // Gone once the field isn't in use.
  await expect(form.getByRole("button", { name: "Plus" })).toBeHidden();
  await form.getByLabel("Anna exact").fill("5 / 0");
  await form.getByRole("button", { name: "Save" }).tap();
  await expect(form.getByText("You can't divide by zero.").last()).toBeVisible();
  await form.getByLabel("Anna exact").fill("28,50 / 3");
  await form.getByLabel("Ben exact").fill("28,50 / 3 * 2");
  await form.getByRole("button", { name: "Save" }).tap();
  await expect(form).toBeHidden();
  const [saved] = (await group.state()).expenses;
  expect(saved.amount_cents).toBe(2850);
  expect(Object.fromEntries(saved.splits.map((s) => [s.member_id, s.share_cents]))).toEqual({ [group.people.Anna]: 950, [group.people.Ben]: 1900 });
});

test("a payment can be typed as a sum", async ({ page }) => {
  const { anna, group } = await flat();
  const id = await group.addPayment(group.people.Ben, group.people.Anna, 1000);
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  const form = await editPayment(page, "Ben paid you");
  await form.getByLabel(/^Amount/).fill("10 - 12");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("That sum has to come to more than zero.")).toHaveCount(2);
  await form.getByLabel(/^Amount/).fill("(10 - 4) * 2");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).payments).toMatchObject([{ id, amount_cents: 1200 }]);
});

test("percentages can have three decimals", async ({ page }) => {
  const { anna, group } = await flat(["Ben", "Cleo"]);
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Thirds");
  await form.getByLabel("Amount (EUR)").fill("90");
  await openSplit(form);
  await form.getByRole("button", { name: "Percent", exact: true }).click();
  await form.getByLabel("Anna percent").fill("33.333");
  await form.getByLabel("Ben percent").fill("33.333");
  await form.getByLabel("Cleo percent").fill("33.334");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).expenses[0].splits.map((s) => s.share_cents)).toEqual([3000, 3000, 3000]);
});

test("share what's left of an exact or percent split", async ({ page }) => {
  const { anna, group } = await flat(["Ben", "Cleo"]);
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  const field = (name: string) => form.getByLabel(name, { exact: true });
  await field("Description").fill("Hotel");
  await openSplit(form);
  await form.getByRole("button", { name: "Exact", exact: true }).click();
  await expect(form.getByRole("button", { name: /^Split the remaining/ })).toBeDisabled();
  await expect(form.getByText("Enter the amount first.")).toBeVisible();

  // To the empty fields, then on top of everyone's.
  await field("Amount (EUR)").fill("100");
  await field("Anna exact").fill("49,99");
  await form.getByRole("button", { name: "Split the remaining €50.01 between 2 people" }).press("Enter");
  // The button is gone, but the focus is still where it was.
  await expect(page.locator(":focus")).toHaveText("Nothing is left to split.");
  await page.keyboard.press("Tab");
  await expect(field("Date")).toBeFocused();
  await expect(field("Ben exact")).toHaveValue("25.01");
  await expect(field("Cleo exact")).toHaveValue("25.00");
  await expect(form.getByRole("button", { name: /remaining/ })).toHaveCount(0);
  await field("Amount (EUR)").fill("130");
  await form.getByRole("button", { name: "Split the remaining €30.00 between 3 people" }).click();
  await expect(field("Anna exact")).toHaveValue("59.99");

  // Over the total there's nothing to share, and it says why.
  await field("Ben exact").fill("90");
  await expect(form.getByRole("button", { name: /^Split the remaining/ })).toBeDisabled();
  await expect(form.getByText("Already over the total, so there's nothing left to split.")).toBeVisible();

  // Someone unticked under "Equally" gets nothing.
  await form.getByRole("button", { name: "Equally", exact: true }).click();
  await form.getByRole("button", { name: "Cleo", exact: true }).click();
  await form.getByRole("button", { name: "Percent", exact: true }).click();
  await field("Anna percent").fill("33.333");
  await form.getByRole("button", { name: "Give the remaining 66.667% to Ben" }).click();
  await expect(field("Ben percent")).toHaveValue("66.667");
  await expect(field("Cleo percent")).toHaveValue("");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  const { splits } = (await group.state()).expenses[0];
  expect(Object.fromEntries(splits.map((s) => [s.member_id, s.share_cents]))).toEqual({ [group.people.Anna]: 4333, [group.people.Ben]: 8667 });
});

test("an expense paid by several people", async ({ page }) => {
  const { anna, group } = await flat(["Ben", "Cleo"]);
  const { Anna, Ben, Cleo } = group.people;
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  const field = (name: string) => form.getByLabel(name, { exact: true });
  await field("Description").fill("Hotel");
  await field("Amount (EUR)").fill("90");
  await openSplit(form);
  await expect(field("Anna paid")).toHaveCount(0);
  await form.getByLabel("Paid by").selectOption("Several people…");

  // Not until it adds up.
  await field("Ben paid").fill("10 * 2");
  await expect(form.getByText("€70.00 left")).toBeVisible();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Who paid: amounts add up to 20.00, 70.00 short of the total.")).toBeVisible();
  // Anna was the payer before, so she's offered the rest.
  await form.getByRole("button", { name: "Give the remaining €70.00 to Anna" }).click();
  await expect(page.locator(":focus")).toHaveText("Nothing is left to split.");
  await expect(field("Anna paid")).toHaveValue("70.00");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).expenses[0].payers).toEqual([
    { member_id: Anna, paid_cents: 7000 },
    { member_id: Ben, paid_cents: 2000 },
  ]);

  const row = main.getByRole("button", { name: /Hotel/ });
  await expect(row).toContainText("You and Ben paid €90.00");
  await expect(row).toContainText("you lent€40.00");
  await expectBalance(page, "You are owed", "€40.00");
  await openFilters(page);
  await page.getByLabel("Filter by person").selectOption(Ben);
  await expect(row).toBeVisible();
  await page.getByLabel("Filter by person").selectOption("all");
  await openTab(page, "Insights");
  await expect(page.getByRole("heading", { name: "Paid vs. share, per person" })).toBeVisible();

  // All of it can be changed, and it can go back to one person.
  await openTab(page, "Expenses");
  await row.click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  await expectPaid(details, "You €70.00");
  await expectPaid(details, "Ben €20.00");
  await details.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: "Edit expense" });
  await expect(edit.getByLabel("Paid by")).toHaveValue("several");
  await expect(edit.getByLabel("Ben paid")).toHaveValue("20.00");
  await edit.getByLabel("Anna paid").fill("");
  await edit.getByLabel("Cleo paid").fill("70");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(row).toContainText("Cleo and Ben paid €90.00");
  await expect(row).toContainText("you borrowed€30.00");
  await row.click();
  await details.getByRole("button", { name: "Edit" }).click();
  await openSplit(edit);
  await edit.getByLabel("Paid by").selectOption(Cleo);
  await expect(edit.getByLabel("Ben paid")).toHaveCount(0);
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  expect((await group.state()).expenses[0].payers).toEqual([{ member_id: Cleo, paid_cents: 9000 }]);
});

test("money back, with several receivers, in every place it shows", async ({ page }) => {
  const { anna, group } = await flat(["Ben", "Cleo"]);
  const { Anna, Ben, Cleo } = group.people;
  await group.addExpense({ paidBy: Anna, among: [Anna, Ben, Cleo], cents: 3000, description: "Groceries" });
  // The usual split applies to money back too.
  const entries = [Anna, Ben, Cleo].map((member_id, i) => ({ member_id, value: [1, 1, 2][i] }));
  await anna.must("PATCH", group.path("/settings"), { default_split: { split_type: "shares", entries } });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog");
  await openMore(form);
  await expect(form.getByRole("button", { name: "Expense", exact: true, pressed: true })).toBeVisible();
  await form.getByLabel("Description").fill("Deposit");
  await form.getByRole("button", { name: "Money back", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Add money back" })).toBeVisible();
  // What was filled in stays.
  await expect(form.getByLabel("Description")).toHaveValue("Deposit");
  await form.getByLabel("Amount (EUR)").fill("40");
  await form.getByLabel("Category").selectOption("Shopping");
  await openSplit(form);
  await expect(form.getByLabel("Cleo shares")).toHaveValue("2");
  await form.getByLabel("Who received it").selectOption("Several people…");
  await form.getByLabel("Ben received").fill("10");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Who received it: amounts add up to 10.00, 30.00 short of the total.")).toBeVisible();
  await form.getByRole("button", { name: "Give the remaining €30.00 to Anna" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  const saved = (await group.state()).expenses.find((e) => e.description === "Deposit")!;
  expect(saved).toMatchObject({ kind: "income", amount_cents: 4000 });
  expect(Object.fromEntries(saved.splits.map((s) => [s.member_id, s.share_cents]))).toEqual({ [Anna]: 1000, [Ben]: 1000, [Cleo]: 2000 });

  const row = main.getByRole("button", { name: /Deposit/ });
  await expect(row).toContainText("You and Ben got back €40.00");
  await expect(row).toContainText("you owe€20.00");
  // 20 owed for the groceries, less the 20 that's the others'.
  await expectBalance(page, "You're settled up");
  await page.getByLabel("Search expenses").fill("refund");
  await expect(main.getByRole("button", { name: /Groceries/ })).toBeHidden();
  await row.click();
  const details = page.getByRole("dialog", { name: "Money back" });
  await expect(details).toContainText("You owe €20.00");
  await expectPaid(details, "You €30.00");
  await expect(details.getByRole("heading", { name: "Each person gets" })).toBeVisible();
  await expectShare(details, "Cleo €20.00 2 shares");
  await details.getByRole("button", { name: "Edit" }).click();
  await openMore(form);
  await expect(page.getByRole("dialog", { name: "Edit money back" }).getByRole("button", { name: "Money back", exact: true, pressed: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();

  await openTab(page, "Activity");
  await expect(page.getByText("Added money back “Deposit” — €40.00 received by Anna and Ben")).toBeVisible();
  await openTab(page, "Insights");
  await expect(page.getByRole("region", { name: "Totals" })).toHaveText(/^Spent by the group-€10\.00.*After money back\.$/);
  // Only what cost something has a bar.
  const legend = page.getByRole("main").getByRole("listitem");
  await expect(legend.nth(0)).toHaveText("Food & drink100%€30.00");
  await expect(legend.nth(1)).toHaveText("Not in the chart, because more came back than was spent:");
  await expect(legend.nth(2)).toHaveText("Shopping-€40.00");
  await expect(legend.nth(0).locator(".bg-accent")).toHaveCount(1);
  await expect(legend.nth(2).locator(".bg-accent")).toHaveCount(0);
});

test("settle up", async ({ page }) => {
  const { anna, group } = await flat();
  await group.addExpense({ paidBy: group.people.Ben, among: [group.people.Anna, group.people.Ben], cents: 5000 });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await expectBalance(page, "You owe", "€25.00");

  await openTab(page, "Balances");
  await expect(page.getByText("You owe Ben", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Settle", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Settle up" });
  await expect(form.getByLabel(/^Amount/)).toHaveValue("25.00");
  await form.getByLabel(/^Amount/).fill("12.500");
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(form.getByText("Type 12500 or 12.50.")).toBeVisible();
  await form.getByLabel(/^Amount/).fill("25,00");
  await form.getByRole("button", { name: "Record payment" }).click();

  await expect(form).toBeHidden();
  await expect(page.getByText("Everyone is settled up")).toBeVisible();
  await expectBalance(page, "You're settled up");
  await openTab(page, "Expenses");
  await expect(page.getByRole("button", { name: /You paid Ben €25\.00/ })).toBeVisible();
});

test("an expense and a payment of someone who was archived can still be edited", async ({ page }) => {
  const { anna, group } = await flat(["Ben"]);
  const { Anna, Ben } = group.people;
  await group.addExpense({ paidBy: Anna, among: { [Anna]: 1, [Ben]: 1 }, split: "shares", description: "Lunch" });
  await group.addPayment(Ben, Anna, 500);
  await anna.must("PATCH", group.path(`/members/${Ben}`), { archived: true });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);

  await page.getByRole("button", { name: /Lunch/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit expense" });
  await expect(form.getByRole("listitem").getByText("Ben (former member)")).toBeVisible();
  await expect(form.getByLabel("Ben shares")).toHaveValue("1");
  await form.getByLabel("Paid by").selectOption(Ben);
  await form.getByLabel("Description").fill("Brunch");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();

  const payment = await editPayment(page, "Ben paid you");
  await expect(payment.getByLabel("Who paid")).toHaveValue(Ben);
  await payment.getByLabel("Note (optional)").fill("Cash");
  await payment.getByRole("button", { name: "Save" }).click();
  await expect(payment).toBeHidden();

  const { expenses, payments } = await group.state();
  expect(expenses).toMatchObject([{ description: "Brunch", payers: [{ member_id: Ben, paid_cents: 1000 }] }]);
  expect(Object.fromEntries(expenses[0].splits.map((s) => [s.member_id, s.share_cents]))).toEqual({ [Anna]: 500, [Ben]: 500 });
  expect(payments).toMatchObject([{ from_member: Ben, to_member: Anna, amount_cents: 500, note: "Cash" }]);
});

test("someone removed from the group while a form is open stays in its split", async ({ page }) => {
  const { anna, group } = await flat(["Ben", "Cleo", "Dan"]);
  const { Anna, Ben, Cleo, Dan } = group.people;
  const shares = Object.fromEntries([Anna, Ben, Cleo].map((id) => [id, 1]));
  await anna.must("PATCH", group.path("/settings"), { default_split: { split_type: "shares", entries: [Anna, Ben, Cleo].map((member_id) => ({ member_id, value: 1 })) } });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  const form = page.getByRole("dialog");
  const refreshed = async (people: number) => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText(`${people} ${people === 1 ? "person" : "people"}`, { exact: true })).toBeVisible();
  };
  const saved = async (description: string) => {
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toBeHidden();
    const { splits } = (await group.state()).expenses.find((e) => e.description === description)!;
    return Object.fromEntries(splits.map((s) => [s.member_id, s.share_cents]));
  };

  // A new expense, while Cleo is archived and, without any history, Dan is deleted.
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await form.getByLabel("Description").fill("Taxi");
  await form.getByLabel("Amount (EUR)").fill("9");
  await openSplit(form);
  await form.getByLabel("Dan shares").fill("3");
  await anna.must("PATCH", group.path(`/members/${Cleo}`), { archived: true });
  await anna.must("DELETE", group.path(`/members/${Dan}`));
  await refreshed(2);
  await expect(form.getByRole("listitem").getByText("Cleo (former member)")).toBeVisible();
  // Someone deleted can't be in an expense any more. Leaving them out is up to the person filling it in.
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("One of the selected people no longer exists.")).toBeVisible();
  await form.getByLabel("Dan shares").fill("");
  expect(await saved("Taxi")).toEqual({ [Anna]: 300, [Ben]: 300, [Cleo]: 300 });

  // An existing one, while Ben is.
  const id = await group.addExpense({ paidBy: Anna, among: shares, cents: 600, split: "shares", description: "Bus" });
  await group.addPayment(Ben, Anna, 500);
  await refreshed(2);
  await page.getByRole("button", { name: /Bus/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await anna.must("PATCH", group.path(`/members/${Ben}`), { archived: true });
  await refreshed(1);
  await form.getByLabel("Amount (EUR)").fill("12");
  expect(await saved("Bus")).toEqual({ [Anna]: 400, [Ben]: 400, [Cleo]: 400 });
  expect((await group.state()).expenses.map((e) => e.id)).toContain(id);
});

test("correct a recorded payment", async ({ page }) => {
  const { anna, group } = await flat(["Ben", "Cleo"]);
  await group.addPayment(group.people.Ben, group.people.Anna, 1000);
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  const form = await editPayment(page, "Ben paid you");

  await expect(form.getByLabel(/^Amount/)).toHaveValue("10.00");
  await expect(form.getByLabel("Who paid")).toHaveValue(group.people.Ben);
  await expect(form.getByLabel("Date")).toHaveValue("2026-06-02");
  await form.getByLabel(/^Amount/).fill("12,50");
  await form.getByLabel("Who paid").selectOption(group.people.Cleo);
  await form.getByLabel("Date").fill("2026-06-05");
  await form.getByLabel("Note (optional)").fill("Cash");
  await form.getByRole("button", { name: "Save" }).click();

  await expect(form).toBeHidden();
  await expect(page.getByRole("button", { name: /Cleo paid you Cash €12\.50/ })).toBeVisible();
  expect((await group.state()).payments).toMatchObject([{ from_member: group.people.Cleo, amount_cents: 1250, payment_date: "2026-06-05", note: "Cash" }]);
  await openTab(page, "Activity");
  await expect(page.getByText("Updated payment: Cleo → Anna €12.50")).toBeVisible();
});

test.describe("on a slow connection", () => {
  test.use(INTERCEPT);

  test("a slow, older refresh can't undo a newer one", async ({ page }) => {
    const { anna, group } = await flat();
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}`);
    await expect(page.getByText("No expenses yet")).toBeVisible();

    // Hold the answer to the next refresh, which doesn't have the expense yet.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const delivered = new Promise<void>((resolve) => {
      void page.route(
        "**/state",
        async (route) => {
          const old = await route.fetch();
          await held;
          await route.fulfill({ response: old });
          resolve();
        },
        { times: 1 },
      );
    });
    const asked = page.waitForRequest("**/state");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await asked;

    await page.getByRole("button", { name: "Add expense" }).first().click();
    const form = page.getByRole("dialog", { name: "Add an expense" });
    await form.getByLabel("Description").fill("Fresh");
    await form.getByLabel("Amount (EUR)").fill("10");
    await form.getByRole("button", { name: "Save" }).click();
    const row = page.getByRole("button", { name: /Fresh/ });
    await expect(row).toBeVisible();

    const response = page.waitForResponse("**/state");
    release();
    await delivered;
    await (await response).finished();
    // Two frames, for React to have shown it if it was going to.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(row).toBeVisible();
  });
});
