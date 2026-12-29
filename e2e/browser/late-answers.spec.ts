import type { Page } from "@playwright/test";
import { editPayment, expect, expectBalance, groupLink, holdNext, INTERCEPT, openPerson, openSplit, openTab, signInAs, test, twoFrames } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

// Answers that come after someone went on to something else.
test.use(INTERCEPT);

async function flat(page: Page) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  await signInAs(page, anna);
  return { anna, group, Anna: group.people.Anna, Ben: group.people.Ben };
}
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });
const field = (page: Page, name: string) => page.getByRole("dialog").getByLabel(name, { exact: true });

async function typeTaxi(page: Page) {
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await field(page, "Description").fill("Taxi");
  await field(page, "Amount (EUR)").fill("9");
}
/** The form for the taxi is as it was, and saves a new expense. */
async function expectTaxi(page: Page) {
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog(page, "Add an expense")).toBeVisible();
  await expect(field(page, "Description")).toHaveValue("Taxi");
  const sent = page.waitForRequest((r) => r.method() !== "GET");
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  const request = await sent;
  expect([request.method(), new URL(request.url()).pathname.split("/").pop(), request.postDataJSON().description]).toEqual(["POST", "expenses", "Taxi"]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("picks that take a while don't open anything once the details are closed", async ({ page }) => {
  const { anna, group, Anna, Ben } = await flat(page);
  const id = await group.addItemized({ paidBy: Anna, items: [["Soup", 1000, [Anna]]] });
  const { link } = await anna.must("POST", group.path(`/expenses/${id}/link`), {});
  const { bill, version } = await anna.must("POST", "/api/picks/open", { token: link.token });
  await anna.must("PUT", "/api/picks", { token: link.token, member_id: Ben, item_ids: [bill.items[0].id], version, seen: [] });
  await page.goto(`/groups/${group.id}`);
  const use = async () => {
    await page
      .getByRole("main")
      .getByRole("button", { name: /Dinner/ })
      .click();
    await expect(page.getByText("Ben has picked.")).toBeVisible();
    const letGo = await holdNext(page, "GET", "/link");
    await page.getByRole("button", { name: "Use these picks" }).click();
    await expect(page.getByRole("button", { name: "Loading the picks…" })).toBeDisabled();
    await dialog(page, "Expense details").getByRole("button", { name: "Close" }).click();
    return letGo;
  };

  let letGo = await use();
  await letGo();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Nor if the same details were opened again.
  letGo = await use();
  await page
    .getByRole("main")
    .getByRole("button", { name: /Dinner/ })
    .click();
  await letGo();
  await expect(page.getByText("Ben has picked.")).toBeVisible();
  await expect(dialog(page, "Expense details")).toBeVisible();
  await dialog(page, "Expense details").getByRole("button", { name: "Close" }).click();

  letGo = await use();
  await typeTaxi(page);
  await letGo();
  await expectTaxi(page);
  const { expenses } = await group.state();
  expect(expenses.map((e) => [e.description, e.amount_cents]).toSorted()).toEqual([
    ["Dinner", 1000],
    ["Taxi", 900],
  ]);
});

test("what's typed never moves to something else, whatever opens that", async ({ page }) => {
  const { group, Anna, Ben } = await flat(page);
  await group.addSchedule({ paidBy: Anna, among: [Ben], description: "Rent" });
  await group.addPayment(Ben, Anna, 100);
  await group.addPayment(Ben, Anna, 200);
  await page.goto(`/groups/${group.id}`);
  // These buttons are behind the open dialog, so nobody can reach them. This stands for anything else that opens a dialog.
  const openBehind = (name: string | RegExp, n = 0) =>
    page
      .getByRole("main")
      .getByRole("button", { name, includeHidden: true })
      .nth(n)
      .evaluate((button: HTMLElement) => button.click());

  await page.getByRole("button", { name: /^Repeating/ }).click();
  await typeTaxi(page);
  // It asks first, and whoever says no still has it.
  const asked: string[] = [];
  let agree = false;
  page.on("dialog", (d) => {
    asked.push(d.message());
    return agree ? d.accept() : d.dismiss();
  });
  await openBehind("Edit repeating Rent");
  await expect.poll(() => asked).toEqual(["Close this without saving? What you entered will be lost."]);
  await expect(field(page, "Description")).toHaveValue("Taxi");
  agree = true;
  await openBehind("Edit repeating Rent");
  await expect(field(page, "Description")).toHaveValue("Rent");
  expect(asked).toHaveLength(2);
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();

  await openBehind(/Ben paid you/, 0);
  await dialog(page, "Payment details").getByRole("button", { name: "Edit" }).click();
  await expect(field(page, "Amount (EUR)")).toHaveValue(/^[12]\.00$/);
  await field(page, "Amount (EUR)").fill("77");
  await openBehind(/Ben paid you/, 1);
  await dialog(page, "Payment details").getByRole("button", { name: "Edit" }).click();
  await expect(field(page, "Amount (EUR)")).toHaveValue(/^[12]\.00$/);
});

test("a delete or save that takes a while doesn't close what was opened since", async ({ page }) => {
  const { group, Anna, Ben } = await flat(page);
  await group.addExpense({ paidBy: Anna, among: [Ben], description: "Lunch" });
  await group.addPayment(Ben, Anna, 100);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("main").getByRole("button", { name: /Lunch/ }).click();
  await dialog(page, "Expense details").getByRole("button", { name: "Delete" }).click();
  let letGo = await holdNext(page, "DELETE", "/expenses/");
  await dialog(page, "Expense details").getByRole("button", { name: "Delete" }).click();
  await dialog(page, "Expense details").getByRole("button", { name: "Close" }).click();
  await typeTaxi(page);
  await letGo();
  await expect(page.getByRole("main").getByRole("button", { name: /Lunch/ })).toHaveCount(0);
  await expectTaxi(page);

  await editPayment(page, "Ben paid you");
  await field(page, "Amount (EUR)").fill("5");
  letGo = await holdNext(page, "PATCH", "/payments/");
  await page.getByRole("dialog").locator("button[type=submit]").click();
  page.once("dialog", (d) => {
    expect(d.message()).toContain("This is still being saved.");
    return d.accept();
  });
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await typeTaxi(page);
  await letGo();
  await expectTaxi(page);
});

test("a payment can't be changed while it's being saved, and can again if that fails", async ({ page }) => {
  const { group, Anna, Ben } = await flat(page);
  await group.addExpense({ paidBy: Anna, among: [Ben], description: "Lunch" });
  await page.goto(`/groups/${group.id}`);
  let fail = () => {};
  const held = new Promise<void>((resolve) => (fail = resolve));
  await page.route("**/payments", async (route) => {
    await held;
    await route.fulfill({ status: 500, json: { error: "Not today." } });
  });
  await openTab(page, "Balances");
  await page.getByRole("button", { name: "Settle", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Settle up" });
  const amount = field(page, "Amount (EUR)");
  await form.getByLabel("Who paid").selectOption(Ben);
  await form.getByLabel("Paid to").selectOption(Anna);
  const suggestion = form.getByRole("button", { name: /Use this amount$/ });
  const plus = form.getByRole("button", { name: "Plus" });
  await amount.fill("5");
  await expect(plus).toBeVisible();
  await amount.press("Enter");
  await expect(form.getByRole("button", { name: "Saving…" })).toBeVisible();
  for (const name of ["Who paid", "Paid to"]) await expect(form.getByLabel(name)).toBeDisabled();
  for (const input of [amount, form.getByLabel("Date"), form.getByLabel("Note (optional)")]) await expect(input).not.toBeEditable();
  await expect(suggestion).toBeDisabled();
  await expect(plus).toBeHidden();
  await page.keyboard.type("7");
  fail();
  await expect(form.getByText("Not today.")).toBeVisible();
  await expect(amount).toHaveValue("5");
  await expect(amount).toBeFocused();
  await page.keyboard.type("7");
  await expect(amount).toHaveValue("57");
  await expect(form.getByLabel("Who paid")).toBeEnabled();
});

test("an expense can't be changed while it's being saved, and can again if that fails", async ({ page }) => {
  const { group, Anna } = await flat(page);
  await page.goto(`/groups/${group.id}`);
  let fail = () => {};
  await page.route("**/expenses", async (route) => {
    await new Promise<void>((resolve) => (fail = resolve));
    await route.fulfill({ status: 500, json: { error: "Not today." } });
  });
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog");
  const save = async (from: string) => {
    await field(page, from).press("Enter");
    await expect(form.getByRole("button", { name: "Saving…" })).toBeVisible();
  };
  /** Everything to tap or type in, but for closing it. */
  const open = () =>
    form
      .locator("form")
      .evaluate((f: HTMLFormElement) =>
        [...f.elements]
          .filter((el) => el.tagName !== "FIELDSET" && !(el as HTMLInputElement).hidden && !(el as HTMLInputElement).readOnly && !(el as HTMLButtonElement).disabled)
          .map((el) => el.outerHTML),
      );
  const failed = async (from: string, value: string) => {
    expect(await open()).toEqual([]);
    await page.keyboard.type("7");
    fail();
    await expect(form.getByText("Not today.")).toBeVisible();
    await expect(field(page, from)).toHaveValue(value);
    await expect(field(page, from)).toBeFocused();
    await page.keyboard.type("7");
    await expect(field(page, from)).toHaveValue(`${value}7`);
    await field(page, from).fill(value);
    expect((await open()).length).toBeGreaterThan(15);
  };

  await field(page, "Description").fill("Dinner");
  await field(page, "Amount (EUR)").fill("20");
  await openSplit(form);
  await form.getByLabel("Paid by").selectOption("Several people…");
  await field(page, "Anna paid").fill("20");
  // The ones of the field before go a moment later.
  await expect(form.getByRole("button", { name: "Plus" })).toHaveCount(1);
  await save("Anna paid");
  await expect(form.getByRole("button", { name: "Plus" })).toHaveCount(0);
  await failed("Anna paid", "20");

  await form.getByLabel("Paid by").selectOption(Anna);
  await form.getByRole("button", { name: "Exact", exact: true }).click();
  await field(page, "Ben exact").fill("20");
  await save("Ben exact");
  await failed("Ben exact", "20");

  await field(page, "Amount (EUR)").fill("");
  await form.getByRole("button", { name: "By item" }).click();
  await field(page, "Item 1 name").fill("Soup");
  await field(page, "Item 1 amount").fill("20");
  await form.getByRole("button", { name: "Everyone" }).click();
  // Again, so that typing goes on at the end.
  await field(page, "Description").fill("Dinner");
  await save("Description");
  await failed("Description", "Dinner");
});

test("a group that's created after cancelling is only added to the list", async ({ page }) => {
  await flat(page);
  await page.goto("/");
  const start = async (name: string) => {
    await page.getByRole("button", { name: "New group" }).click();
    await field(page, "Group name").fill(name);
  };
  await start("Trip");
  const letGo = await holdNext(page, "POST", "/api/groups");
  await page.getByRole("button", { name: "Create group" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await start("Office");
  await letGo();
  await expect(groupLink(page, "Trip", true)).toBeVisible();
  await expect(field(page, "Group name")).toHaveValue("Office");
  await expect(page).toHaveURL("/");
});

test("a file that takes a while to read waits until the open dialog is closed", async ({ page }) => {
  const { group } = await flat(page);
  await page.goto(`/groups/${group.id}#settings`);
  const letGo = await holdNext(page, "POST", "/import/preview");
  const csv = "Date,Description,Category,Cost,Currency,A,B\n2026-07-04,Imported,General,20.00,EUR,10.00,-10.00\n";
  await page.getByLabel("File from Splitwise").setInputFiles({ name: "a.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await field(page, "Description").fill("Taxi");
  await letGo();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(field(page, "Description")).toHaveValue("Taxi");
  page.once("dialog", (d) => d.accept());
  await page.keyboard.press("Escape");
  await expect(dialog(page, "Import from Splitwise")).toBeVisible();
});

test("a change that fails after someone else signed in says nothing to them", async ({ page }) => {
  const ben = await newUser("Ben");
  const { anna, group, Anna, Ben } = await flat(page);
  await group.join(ben, "Ben");
  await group.addExpense({ paidBy: Anna, among: [Ben], cents: 1000 });
  const alert = page.getByRole("alert").filter({ hasText: "Not today." });
  const toggle = page.getByRole("switch", { name: "Simplify debts" });
  for (const next of [null, ben]) {
    await signInAs(page, anna);
    await page.goto("about:blank");
    await page.goto(`/groups/${group.id}#balances`);
    await expectBalance(page, "You are owed", "€10.00");
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    await page.route("**/settings", async (route) => {
      await held;
      await route.fulfill({ status: 500, json: { error: "Not today." } });
    });
    const sent = page.waitForRequest("**/settings");
    await toggle.click();
    await sent;
    if (next) {
      // In another tab.
      await signInAs(page, next);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expectBalance(page, "You owe", "€10.00");
    }
    const answer = page.waitForResponse("**/settings");
    letGo();
    await (await answer).finished();
    await twoFrames(page);
    // Whoever made the change is told.
    await expect(alert).toHaveCount(next ? 0 : 1);
    await page.unroute("**/settings");
  }
});

test("names typed while another one is being saved aren't lost", async ({ page }) => {
  const { group } = await flat(page);
  await page.goto(`/groups/${group.id}#people`);
  const add = page.getByLabel("Add a person");
  await add.fill("Dan");
  let letGo = await holdNext(page, "POST", "/members");
  await add.press("Enter");
  await expect(add).not.toBeEditable();
  await letGo();
  await expect(add).toHaveValue("");
  await expect(add).toBeEditable();

  await openPerson(page, "Ben");
  await page.getByRole("button", { name: "Rename Ben" }).click();
  const rename = page
    .getByRole("main")
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Save name" }) });
  await rename.getByRole("textbox").fill("Benno");
  letGo = await holdNext(page, "PATCH", "/members/");
  await rename.getByRole("textbox").press("Enter");
  await expect(rename.getByRole("textbox")).not.toBeEditable();
  await expect(rename.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await letGo();
  await expect(page.getByRole("button", { name: "Rename Benno" })).toBeVisible();
});

test("signing in can't be switched to something else while it's under way", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email").fill("nobody@example.com");
  await page.getByLabel("Password", { exact: true }).fill("wrong password");
  const letGo = await holdNext(page, "POST", "/auth/email/login");
  await page.locator("form").getByRole("button", { name: "Sign in" }).click();
  const others = ["Create account", "Forgot password?"].map((name) => page.getByRole("button", { name }));
  for (const other of others) await expect(other).toBeDisabled();
  await letGo();
  for (const other of others) await expect(other).toBeEnabled();
});
