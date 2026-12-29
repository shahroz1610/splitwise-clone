import type { Locator, Page } from "@playwright/test";
import { expect, expectBalance, expectShare, holdNext, INTERCEPT, openMore, openSplit, signInAs, test } from "../support/browser";
import { expense, itemized, newGroup, newUser } from "../support/fixtures";

async function flat(page: Page, people = ["Ben", "Cleo"]) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people });
  await signInAs(page, anna);
  const saved = async () => {
    const [e] = (await group.state()).expenses;
    return { ...e, shares: Object.fromEntries(e.splits.map((s) => [s.member_id, s.share_cents])) };
  };
  return { anna, group, saved };
}

async function openForm(page: Page, groupId: string, split = openSplit) {
  await page.goto(`/groups/${groupId}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog");
  await split(form);
  return form;
}

const splitBy = (form: Locator, name: string) => form.getByRole("button", { name, exact: true }).click();
/** Tap people on the item with this number. */
async function tap(form: Locator, item: number, ...names: string[]) {
  for (const name of names) await form.getByRole("list", { name: "Items" }).locator("> li").nth(item).getByRole("button", { name, exact: true }).tap();
}
const field = (form: Locator, name: string) => form.getByLabel(name, { exact: true });
const save = (form: Locator) => form.getByRole("button", { name: "Save", exact: true }).click();
const owes = (form: Locator) => form.getByRole("list", { name: "What each person owes" }).getByRole("listitem");

test("split a bill by item, look at it, change it, and split it another way", async ({ page }) => {
  const { group, saved } = await flat(page);
  const { Anna, Ben, Cleo } = group.people;
  const form = await openForm(page, group.id);
  await field(form, "Description").fill("Dinner");
  await splitBy(form, "By item");
  await expect(field(form, "Amount (EUR)")).not.toBeEditable();

  // Enter goes from field to field, and makes a new item after the last.
  await field(form, "Item 1 name").fill("Pasta");
  await page.keyboard.press("Enter");
  await expect(field(form, "Item 1 amount")).toBeFocused();
  await page.keyboard.type("12");
  await page.keyboard.press("Enter");
  await expect(field(form, "Item 2 name")).toBeFocused();
  await page.keyboard.type("Wine");
  await field(form, "Item 2 amount").fill("9 * 2");
  await expect(form.getByText("= €18.00")).toBeVisible();
  await form.getByRole("button", { name: "Add item" }).tap();
  await expect(field(form, "Item 3 name")).toBeFocused();
  await expect(form.getByText("To see what each person owes: Item 1 (“Pasta”): choose who had it.")).toBeVisible();
  await tap(form, 0, "Anna");
  await tap(form, 1, "Everyone");
  await expect(form.getByRole("list", { name: "Items" }).locator("> li").nth(1).getByRole("button", { pressed: true })).toHaveCount(4);
  await tap(form, 1, "Ben");
  await field(form, "Tip").fill("3");
  await field(form, "Discount").fill("1.50");
  await expect(field(form, "Amount (EUR)")).toHaveValue("31.50");
  await expect(owes(form)).toHaveText([/Anna€22\.05/, /Cleo€9\.45/]);

  // The empty one at the end doesn't count.
  await save(form);
  await expect(form).toBeHidden();
  expect(await saved()).toMatchObject({ amount_cents: 3150, split_type: "itemized", shares: { [Anna]: 2205, [Cleo]: 945 } });
  await expectBalance(page, "You are owed", "€9.45");

  const row = page.getByRole("main").getByRole("button", { name: /Dinner/ });
  await row.click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  await expect(details).toContainText("split by item");
  await expect(details.getByRole("region", { name: "Items" }).getByRole("listitem")).toHaveText([/PastaYou€12\.00/, /WineYou and Cleo€18\.00/, /Tip €3\.00/, /Discount -€1\.50/]);
  await expect(details).toContainText("You lent €9.45");
  await expectShare(details, "Cleo €9.45");

  // It opens as it was, and items can go.
  await details.getByRole("button", { name: "Edit" }).click();
  await expect(field(form, "Item 1 name")).toHaveValue("Pasta");
  await expect(field(form, "Item 2 amount")).toHaveValue("18.00");
  await expect(field(form, "Tax")).toHaveValue("");
  await expect(field(form, "Discount")).toHaveValue("1.50");
  await form.getByRole("button", { name: "Remove Item 1 (“Pasta”)" }).click();
  await expect(field(form, "Item 1 name")).toHaveValue("Wine");
  await expect(field(form, "Item 1 name")).toBeFocused();
  await tap(form, 0, "Ben");
  await save(form);
  await expect(form).toBeHidden();
  expect(await saved()).toMatchObject({ amount_cents: 1950, shares: { [Anna]: 650, [Ben]: 650, [Cleo]: 650 } });

  // Another way to split takes over what the items came to, and says that they go.
  await row.click();
  await details.getByRole("button", { name: "Edit" }).click();
  await splitBy(form, "Equally");
  await expect(field(form, "Amount (EUR)")).toHaveValue("19.50");
  await expect(form.getByText("This way of splitting leaves out your item, tip and discount: they aren't saved. Choose By item to go back.")).toBeVisible();
  await save(form);
  await expect(form).toBeHidden();
  expect((await saved()).split_type).toBe("equal");
  await row.click();
  await expect(details).toContainText("split equally");
  await expect(details.getByRole("region", { name: "Items" })).toHaveCount(0);
});

test("an amount that was there before is compared with the items, not replaced without a word", async ({ page }) => {
  const { group, saved } = await flat(page);
  const form = await openForm(page, group.id);
  await field(form, "Description").fill("Dinner");
  await field(form, "Amount (EUR)").fill("50");
  await splitBy(form, "By item");
  await expect(form.getByText("€50.00 of the €50.00 you entered isn't in the items yet.")).toBeVisible();
  await field(form, "Item 1 name").fill("Pasta");
  await field(form, "Item 1 amount").fill("37.60");
  await tap(form, 0, "Everyone");
  await expect(form.getByText("€12.40 of the €50.00 you entered isn't in the items yet.")).toBeVisible();
  await save(form);
  await expect(form.getByText("Correct the items, or use what they come to as the amount.")).toBeVisible();
  await field(form, "Tip").fill("15");
  await expect(form.getByText("The items come to €2.60 more than the €50.00 you entered.", { exact: true })).toBeVisible();

  // It's still there for another way to split, and so are the items after that.
  await splitBy(form, "Exact");
  await expect(field(form, "Amount (EUR)")).toHaveValue("50");
  await field(form, "Ben exact").fill("20");
  await splitBy(form, "By item");
  await expect(field(form, "Item 1 amount")).toHaveValue("37.60");
  await splitBy(form, "Exact");
  await expect(field(form, "Ben exact")).toHaveValue("20");
  await splitBy(form, "By item");

  await field(form, "Tip").fill("12.40");
  await expect(form.getByRole("button", { name: /as the amount$/ })).toHaveCount(0);
  await field(form, "Tip").fill("");
  await form.getByRole("button", { name: "Use €37.60 as the amount" }).click();
  await expect(form.getByRole("button", { name: /as the amount$/ })).toHaveCount(0);
  await save(form);
  await expect(form).toBeHidden();
  expect((await saved()).amount_cents).toBe(3760);
});

test("says what's missing or can't be read", async ({ page }) => {
  const { group } = await flat(page);
  const form = await openForm(page, group.id);
  await field(form, "Description").fill("Dinner");
  await splitBy(form, "By item");
  const refused = async (message: string) => {
    await save(form);
    await expect(form.locator("form > p").getByText(message)).toBeVisible();
  };
  await refused("Add at least one item.");
  await tap(form, 0, "Anna");
  await refused("Item 1: say what it is.");
  await field(form, "Item 1 name").fill("Wine");
  await refused("Item 1 (“Wine”): enter an amount greater than zero.");
  await field(form, "Item 1 amount").fill("12.500");
  await refused("Item 1 (“Wine”): “12.500” could mean two different amounts. Type 12500 or 12.50.");
  await expect(field(form, "Amount (EUR)")).toHaveValue("");
  await field(form, "Item 1 amount").fill("12.50");
  await field(form, "Tip").fill("10%");
  await refused("Tip: “10%” isn't an amount.");
  await field(form, "Tip").fill("");
  await field(form, "Discount").fill("12.50");
  await refused("The discount has to be less than everything else together.");
  await field(form, "Discount").fill("-1");
  await refused("The discount can't be negative.");
  await field(form, "Discount").fill("");
  await tap(form, 0, "Anna");
  await refused("Item 1 (“Wine”): choose who had it.");
  expect((await group.state()).expenses).toEqual([]);
});

test("not for money back or what repeats, but the items are kept until that's decided", async ({ page }) => {
  const { group, saved } = await flat(page);
  const form = await openForm(page, group.id);
  await field(form, "Description").fill("Dinner");
  await splitBy(form, "By item");
  await field(form, "Item 1 name").fill("Pasta");
  await field(form, "Item 1 amount").fill("30");
  await tap(form, 0, "Everyone");
  await openMore(form);
  for (const [there, back, reason] of [
    [() => splitBy(form, "Money back"), () => splitBy(form, "Expense"), "Money back can't be split by item."],
    [
      () => form.getByLabel("Repeat").selectOption("Every month"),
      () => form.getByLabel("Repeat").selectOption("Doesn't repeat"),
      "An expense that repeats can't be split by item.",
    ],
  ] as const) {
    await there();
    await expect(form.getByText(`${reason} Choose another way to split it. Until you close this,`)).toBeVisible();
    await expect(form.getByRole("button", { name: "By item" })).toHaveCount(0);
    await save(form);
    await expect(form.getByText(`${reason} Choose another way to split it.`, { exact: true })).toBeVisible();
    await back();
    await expect(field(form, "Item 1 name")).toHaveValue("Pasta");
  }
  await splitBy(form, "Money back");
  await splitBy(form, "Equally");
  await expect(field(form, "Amount (EUR)")).toHaveValue("30.00");
  await expect(form.getByText("This way of splitting leaves out your item: it isn't saved.")).toBeVisible();
  await save(form);
  await expect(form).toBeHidden();
  expect(await saved()).toMatchObject({ kind: "income", split_type: "equal", amount_cents: 3000 });
});

test("tax, tip and a discount are mentioned too when another split leaves them out", async ({ page }) => {
  const { group } = await flat(page);
  const form = await openForm(page, group.id);
  const leftOut = form.getByText(/^This way of splitting leaves out/);
  await splitBy(form, "By item");
  await splitBy(form, "Equally");
  await expect(leftOut).toHaveCount(0);
  for (const [name, amount, message] of [
    ["Tip", "3", "your tip: it isn't saved."],
    ["Tax", "oops", "your tax and tip: they aren't saved."],
    ["Item 1 name", "Soup", "your item, tax and tip: they aren't saved."],
    ["Discount", "1", "your item, tax, tip and discount: they aren't saved."],
    ["Item 1 name", "", "your tax, tip and discount: they aren't saved."],
  ]) {
    await splitBy(form, "By item");
    await field(form, name).fill(amount);
    await splitBy(form, "Shares");
    await expect(leftOut).toHaveText(`This way of splitting leaves out ${message} Choose By item to go back.`);
  }
});

test("Enter goes on from tax, tip and discount too, and doesn't save", async ({ page }) => {
  const { group } = await flat(page);
  const form = await openForm(page, group.id);
  await field(form, "Description").fill("Dinner");
  await splitBy(form, "By item");
  await field(form, "Tax").focus();
  for (const next of ["Tip", "Discount", "Date"]) {
    await page.keyboard.press("Enter");
    await expect(field(form, next)).toBeFocused();
  }
  await expect(form.getByText("Add at least one item.", { exact: true })).toHaveCount(0);
});

test("people who left stay on what they had, and someone deleted has to be taken off", async ({ page }) => {
  const { anna, group, saved } = await flat(page, ["Ben", "Cleo", "Dan"]);
  const { Anna, Ben, Dan } = group.people;
  await group.addItemized({ paidBy: Anna, items: [["Soup", 1000, [Anna, Ben]]] });
  await group.addPayment(Ben, Anna, 500);
  await anna.must("PATCH", group.path(`/members/${Ben}`), { archived: true });
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: /Dinner/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit expense" });
  await expect(form.getByRole("button", { name: "Ben (former member)", pressed: true })).toBeVisible();
  await expect(form.getByText("No longer in the group: Ben.")).toBeVisible();
  // Everyone means everyone who's still there.
  await form.getByRole("button", { name: "Add item" }).click();
  await field(form, "Item 2 name").fill("Bread");
  await field(form, "Item 2 amount").fill("3");
  await tap(form, 1, "Everyone");
  await expect(form.getByRole("button", { name: "Ben (former member)", pressed: true })).toHaveCount(1);

  await anna.must("DELETE", group.path(`/members/${Dan}`));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(form.getByText("No longer in the group: Dan, Ben.")).toBeVisible();
  await save(form);
  await expect(form.getByText("One of the selected people no longer exists.")).toBeVisible();
  await tap(form, 1, "Dan (former member)");
  await save(form);
  await expect(form).toBeHidden();
  expect((await saved()).shares).toEqual({ [Anna]: 650, [Ben]: 500, [group.people.Cleo]: 150 });
});

test("ten items fit on a small phone, with room for thumbs", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const names = ["Ben", "Cleo", "Bartholomew-Alexander", "Dan", "Eve", "Finn"];
  const { group, saved } = await flat(page, names);
  const form = await openForm(page, group.id);
  await field(form, "Description").fill("Dinner");
  await splitBy(form, "By item");
  for (let i = 0; i < 10; i++) {
    if (i) await form.getByRole("button", { name: "Add item" }).tap();
    await page.keyboard.type(i === 4 ? "Averylongnamewithoutanyspaces".repeat(3) : `Dish ${i}`);
    if (!i) await field(form, "Item 1 name").fill("Dish 0");
    await field(form, `Item ${i + 1} amount`).fill(String(1234.56 + i));
    await tap(form, i, i % 2 ? "Everyone" : names[i % 6]);
  }
  await expect(owes(form)).not.toHaveCount(0);
  const problems = await form.evaluate((dialog) => {
    const found: string[] = [];
    for (const el of dialog.querySelectorAll("*"))
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === "auto") found.push(`scrolls sideways: ${el.className}`);
    for (const el of dialog.querySelectorAll("ul[aria-label=Items] button, ul[aria-label=Items] input")) {
      const { width, height, right } = el.getBoundingClientRect();
      if (width < 40 || height < 40 || right > innerWidth) found.push(`${el.getAttribute("aria-label")}: ${width} x ${height}, up to ${right}`);
    }
    if (document.documentElement.scrollWidth > innerWidth) found.push("the page scrolls sideways");
    return found;
  });
  expect(problems).toEqual([]);
  await save(form);
  await expect(form).toBeHidden();
  expect((await saved()).amount_cents).toBe(10 * 123456 + 4500);
  await page
    .getByRole("main")
    .getByRole("button", { name: /Dinner/ })
    .click();
  await expect(page.getByRole("region", { name: "Items" }).getByRole("listitem")).toHaveCount(10);
  expect(
    await page.getByRole("dialog").evaluate((d) => [...d.querySelectorAll("*")].some((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === "auto")),
  ).toBe(false);
});

test("with the keyboard alone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { group, saved } = await flat(page, ["Ben"]);
  const form = await openForm(page, group.id, (form) => form.getByRole("button", { name: /^Paid by you/ }).press("Enter"));
  await field(form, "Description").fill("Dinner");
  await form.getByRole("button", { name: "By item" }).press("Enter");
  await field(form, "Item 1 name").focus();
  await page.keyboard.type("Soup");
  for (const key of ["Tab", "8", "Tab", "Tab", "Tab"]) await page.keyboard.press(key);
  // Past the button to remove it and the one for everyone.
  await expect(form.getByRole("group", { name: "Who had Item 1 (“Soup”)" }).getByRole("button", { name: "Anna", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await form.getByRole("button", { name: "Save" }).press("Enter");
  await expect(form).toBeHidden();
  expect((await saved()).shares).toEqual({ [group.people.Ben]: 800 });
});

test.describe("when loading the items", () => {
  test.use(INTERCEPT);

  test("fails, it can be tried again, and it can't be edited before", async ({ page }) => {
    const { group } = await flat(page);
    await group.addItemized({ paidBy: group.people.Anna, items: [["Soup", 1000, [group.people.Ben]]] });
    await page.route("**/bill", (route) => route.abort());
    await page.goto(`/groups/${group.id}`);
    await page.getByRole("button", { name: /Dinner/ }).click();
    const details = page.getByRole("dialog", { name: "Expense details" });
    await expect(details.getByText("Couldn't load the items.")).toBeVisible();
    await expect(details.getByRole("button", { name: "Edit" })).toBeDisabled();
    await page.unroute("**/bill");
    await details.getByRole("button", { name: "Try again" }).click();
    await expect(details.getByText("Soup")).toBeVisible();
    await expect(details.getByRole("button", { name: "Edit" })).toBeEnabled();
  });

  test("turns up another version that can't be loaded, it can be tried again", async ({ page }) => {
    const { anna, group } = await flat(page);
    const { Anna, Ben, Cleo } = group.people;
    const id = await group.addItemized({ paidBy: Anna, items: [["Soup", 1000, [Ben]]] });
    await page.goto(`/groups/${group.id}`);
    const letGo = await holdNext(page, "GET", "/bill");
    await page.getByRole("button", { name: /Dinner/ }).click();
    const details = page.getByRole("dialog", { name: "Expense details" });
    await anna.must("PUT", group.path(`/expenses/${id}`), itemized({ paidBy: Anna, items: [["Cake", 700, [Cleo]]] }));
    await page.route("**/state", (route) => route.abort());
    await letGo();
    await expect(details.getByText("Couldn't load the items.")).toBeVisible();
    await expect(details.getByRole("button", { name: "Edit" })).toBeDisabled();
    await page.unroute("**/state");
    await details.getByRole("button", { name: "Try again" }).click();
    await expect(details.getByText("Cake")).toBeVisible();
    await expectShare(details, "Cleo €7.00");
    await expect(details.getByRole("button", { name: "Edit" })).toBeEnabled();
  });

  test("turns up another version of what's deleted by then, it says so", async ({ page }) => {
    const { anna, group } = await flat(page);
    const { Anna, Ben, Cleo } = group.people;
    const id = await group.addItemized({ paidBy: Anna, items: [["Soup", 1000, [Ben]]] });
    await page.goto(`/groups/${group.id}`);
    const letGoOfBill = await holdNext(page, "GET", "/bill");
    await page.getByRole("button", { name: /Dinner/ }).click();
    const details = page.getByRole("dialog", { name: "Expense details" });
    await anna.must("PUT", group.path(`/expenses/${id}`), itemized({ paidBy: Anna, items: [["Cake", 700, [Cleo]]] }));
    const letGoOfState = await holdNext(page, "GET", "/state");
    await letGoOfBill();
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    await letGoOfState();
    // The comments say so as well.
    await expect(details.getByRole("region", { name: "Items" }).getByText("This was deleted in the meantime.")).toBeVisible();
    await expect(details.getByRole("button", { name: "Edit" })).toBeDisabled();
  });

  test("turns up another version, that's the one that's shown", async ({ page }) => {
    const { anna, group } = await flat(page);
    const { Anna, Ben, Cleo } = group.people;
    const id = await group.addItemized({ paidBy: Anna, items: [["Soup", 1000, [Ben]]] });
    await page.goto(`/groups/${group.id}`);
    const letGo = await holdNext(page, "GET", "/bill");
    await page.getByRole("button", { name: /Dinner/ }).click();
    const details = page.getByRole("dialog", { name: "Expense details" });
    await expectShare(details, "Ben €10.00");
    await anna.must("PUT", group.path(`/expenses/${id}`), itemized({ paidBy: Anna, items: [["Cake", 700, [Cleo]]] }));
    await letGo();
    await expectShare(details, "Cleo €7.00");
    await expect(details.getByText("Cake")).toBeVisible();
    await expect(details.getByText("Soup")).toHaveCount(0);

    // Also when it isn't split by item any more.
    await details.getByRole("button", { name: "Close" }).click();
    await anna.must("PUT", group.path(`/expenses/${id}`), expense({ paidBy: Anna, among: [Ben, Cleo], cents: 900 }));
    await page.getByRole("button", { name: /Dinner/ }).click();
    await expect(details).toContainText("split equally");
    await expect(details.getByRole("button", { name: "Edit" })).toBeEnabled();
  });
});
