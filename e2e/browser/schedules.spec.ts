import { expect, expectBalance, groupLink, INTERCEPT, openMore, openTab, signInAs, test } from "../support/browser";
import { newGroup, newUser, utcDate } from "../support/fixtures";

test("make an expense repeat, change what comes next, and stop it", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  const main = page.getByRole("main");

  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Internet");
  await form.getByLabel("Amount (EUR)").fill("40");
  await expect(form.getByText("Scan a receipt")).toBeVisible();
  await expect(form.getByLabel("Choose photos")).toBeAttached();
  await openMore(form);
  await form.getByLabel("Repeat").selectOption("Every month");
  await expect(form.getByText("Scan a receipt")).toBeHidden();
  await expect(form.getByLabel("Choose photos")).toHaveCount(0);
  await expect(form.getByLabel("First one on")).toBeVisible();
  await expect(form.getByText(/It stays the same each time/)).toBeVisible();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();

  // Today's is there already, marked, and in the balance.
  const row = main.getByRole("button", { name: /Internet Repeating/ });
  await expect(row).toHaveCount(1);
  await expectBalance(page, "You are owed", "€20.00");
  await row.click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  await expect(details.getByText(/Added automatically: every month/)).toBeVisible();
  await page.keyboard.press("Escape");

  await main.getByRole("button", { name: /Repeating expenses \(1\)/ }).click();
  await expect(main.getByText(/€40\.00 every month · next on/)).toBeVisible();
  await main.getByRole("button", { name: "Edit repeating Internet" }).click();
  const edit = page.getByRole("dialog", { name: "Edit what repeats" });
  await expect(edit.getByText("This changes the ones still to come. Expenses that are already there stay as they are.")).toBeVisible();
  await expect(edit.getByLabel("Repeat")).toHaveValue("monthly");
  await edit.getByLabel("Amount (EUR)").fill("50");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(main.getByText(/€50\.00 every month · next on/)).toBeVisible();
  await expect(row).toContainText("€40.00");

  await main.getByRole("button", { name: "Stop repeating Internet" }).click();
  await expect(main.getByText("No more after this. The expenses that are already there stay.")).toBeVisible();
  await main.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(main.getByRole("button", { name: /Repeating expenses/ })).toHaveCount(0);
  await expect(row).toContainText("€40.00");

  await openTab(page, "Activity");
  await expect(page.getByText("Added “Internet” — 40.00 EUR, which repeats every month")).toBeVisible();
  await expect(page.getByText("Stopped repeating “Internet”")).toBeVisible();
});

test("one with someone who left says why it's paused, and goes on once they're taken out of it", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  const { Anna, Ben, Cleo } = group.people;
  await group.addSchedule({ paidBy: Anna, among: [Anna, Ben, Cleo], cents: 90000, description: "Rent", date: utcDate(10) });
  await anna.must("PATCH", group.path(`/members/${Cleo}`), { archived: true });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: /Repeating expenses \(1\).*1 paused/ }).click();
  await expect(main.getByText(/Paused, because Cleo is no longer in the group/)).toBeVisible();

  await main.getByRole("button", { name: "Edit repeating Rent" }).click();
  const edit = page.getByRole("dialog", { name: "Edit what repeats" });
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.getByText("Cleo is no longer in the group.")).toBeVisible();
  await edit.getByRole("button", { name: /Cleo/ }).click();
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(main.getByText(/Paused/)).toHaveCount(0);
  expect((await group.state()).schedules).toMatchObject([{ problem: null, next_date: utcDate(10), splits: [{ share_cents: 45000 }, { share_cents: 45000 }] }]);
});

test("one from an earlier day adds the missed ones straight away", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
  const { Anna, Ben } = group.people;
  await group.addSchedule({ paidBy: Anna, among: [Ben], frequency: "weekly", date: utcDate(-14), description: "Cleaner" });
  await signInAs(page, anna);
  await page.goto("/");
  await expect(groupLink(page, "Flat")).toContainText("€30.00");
});

test.describe("when what's due can't be added", () => {
  test.use(INTERCEPT);

  test("stopping asks first, with the number, and never gives up by itself", async ({ page }) => {
    const anna = await newUser("Anna");
    const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
    const { Anna, Ben } = group.people;
    await group.addSchedule({ paidBy: Anna, among: [Anna, Ben], description: "Rent", date: utcDate(10) });
    const sent: unknown[] = [];
    // The database can't be made to fail from here; the API tests do that.
    await page.route("**/schedules/*", async (route) => {
      const body = route.request().postDataJSON();
      sent.push(body);
      if (body.give_up) return route.continue();
      await route.fulfill({ status: 409, json: { error: "x", code: "cannot_create", count: 3, since: "2026-01-05" } });
    });
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}`);
    const main = page.getByRole("main");
    await main.getByRole("button", { name: /Repeating expenses/ }).click();
    const stop = main.getByRole("button", { name: "Stop repeating Rent" });
    await stop.click();
    await main.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(main.getByText("3 expenses since Jan 5, 2026 couldn't be added. If you stop it anyway, you have to add them by hand.")).toBeVisible();
    // Keeping it forgets the question.
    await main.getByRole("button", { name: "Keep" }).click();
    await stop.click();
    await main.getByRole("button", { name: "Stop", exact: true }).click();
    await main.getByRole("button", { name: "Stop anyway" }).click();
    await expect(main.getByText(/Repeating expenses/)).toHaveCount(0);
    expect(sent).toEqual([{}, {}, { give_up: true }]);
  });
});
