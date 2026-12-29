import type { Locator, Page } from "@playwright/test";
import { deletePayment, editPayment, expect, expectBalance, holdNext, INTERCEPT, openParts, openTab, settleUp, signInAs, test, twoFrames } from "../support/browser";
import { expense, type Group, newGroup, newUser, payment } from "../support/fixtures";

test.use(INTERCEPT);

async function flat(page: Page, people = ["Ben", "Cleo"]) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people });
  await signInAs(page, anna);
  const { Anna, Ben, Cleo } = group.people;
  /** An expense that Ben paid, of which Anna has this share. */
  const owed = async (description: string, cents: number, date: string) =>
    (await anna.must("POST", group.path("/expenses"), { ...expense({ paidBy: Ben, among: [Anna], cents, description }), expense_date: date })).id as string;
  return { anna, group, Anna, Ben, Cleo, owed };
}

const form = (page: Page, name = "Settle up") => page.getByRole("dialog", { name });
const amount = (page: Page) => page.getByRole("dialog").getByLabel("Amount (EUR)", { exact: true });
const tick = (page: Page, name: RegExp) => page.getByRole("dialog").getByRole("checkbox", { name });
const choices = (page: Page) => page.getByRole("group", { name: /Which expenses is it for/ }).getByRole("listitem");
/** Tap one, which ticks it or takes the tick off. */
async function tap(page: Page, name: RegExp, checked: boolean) {
  await openParts(page.getByRole("dialog"));
  await choices(page).filter({ hasText: name }).click();
  await expect(tick(page, name)).toBeChecked({ checked });
}
/** What the form says if someone else changed what's owed, or recorded the same payment. */
const changed = (page: Page) => form(page).getByRole("status").filter({ hasText: "The amount is still" });
const recorded = (page: Page) => form(page).getByRole("status").filter({ hasText: "was recorded after you opened this" });
/** From Balances, with what it can be for in sight. */
async function settle(page: Page) {
  await openTab(page, "Balances");
  await page.getByRole("button", { name: "Settle", exact: true }).click();
  await openParts(form(page));
}
/** A payment that isn't one of the debts that are listed. */
const another = (page: Page) => settleUp(page, /^(Another payment|Record a payment)$/);
/** An expense in the list. Payments that are for it say its name too. */
const row = (page: Page, name: RegExp) =>
  page
    .getByRole("main")
    .getByRole("button", { name })
    .filter({ hasNotText: /You paid (Ben|Cleo)/ });
const paidBack = (page: Page) => page.getByRole("region", { name: "Paying it back" });
/** The offer to fill in what's owed. */
const use = (page: Page) => form(page).getByRole("button", { name: /Use this amount$/ });
const close = (page: Page) => page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
const refresh = async (page: Page) => {
  const answer = page.waitForResponse("**/state");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await (await answer).finished();
};
/** What each payment is for, by the names of the expenses. */
async function saved(group: Group) {
  const { expenses, payments } = await group.state();
  return payments.map((p) => [p.amount_cents, Object.fromEntries(p.parts.map((x) => [expenses.find((e) => e.id === x.expense_id)!.description, x.amount_cents]))]);
}

test("from the form of a payment: tick what it's for, oldest first, and see it on the expenses", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const { group, owed } = await flat(page);
  await owed("Taxi", 900, "2026-05-02");
  await owed("Dinner", 2500, "2026-05-01");
  await page.goto(`/groups/${group.id}`);
  await settle(page);
  await expect(amount(page)).toHaveValue("34.00");
  await expect(choices(page)).toHaveText([/Taxi.*May 2, 2026.*€9\.00/, /Dinner.*May 1, 2026.*€25\.00/]);
  // All of it's really owed, so there's nothing to add.
  await expect(form(page).getByText(/may be settled already/)).toHaveCount(0);

  // It's the sum of what's ticked, as long as nobody typed another one.
  await tap(page, /Taxi/, true);
  await expect(amount(page)).toHaveValue("9.00");
  await tap(page, /Dinner/, true);
  await expect(amount(page)).toHaveValue("34.00");
  await tap(page, /Taxi/, false);
  await expect(amount(page)).toHaveValue("25.00");
  await tap(page, /Dinner/, false);
  await expect(amount(page)).toHaveValue("34.00");
  await tap(page, /Dinner/, true);

  // A typed one stays, and what happens then is there to see.
  await amount(page).fill("30");
  await expect(form(page).getByText("The other €5.00 counts as a payment that isn't for any expense.")).toBeVisible();
  await tap(page, /Taxi/, true);
  await expect(amount(page)).toHaveValue("30");
  await expect(choices(page)).toHaveText([/Taxi.*€5\.00 of €9\.00$/, /Dinner.*€25\.00$/]);
  await expect(form(page).getByText("That's €4.00 less than what's open on these. The oldest are paid first.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await form(page).getByRole("button", { name: "Record payment" }).click();
  await expect(form(page)).toBeHidden();
  expect(await saved(group)).toEqual([[3000, { Dinner: 2500, Taxi: 500 }]]);

  await expectBalance(page, "You owe", "€4.00");
  await openTab(page, "Expenses");
  await expect(page.getByText("For Dinner and Taxi")).toBeVisible();
  await expect(row(page, /Dinner/)).toContainText("Marked as paid back");
  await expect(row(page, /Taxi/)).not.toContainText("Marked as paid back");
  await row(page, /Dinner/).click();
  await expect(paidBack(page)).toContainText("€25.00 marked as paid");
  await expect(paidBack(page).getByRole("button")).toHaveCount(0);
  await close(page);
  await row(page, /Taxi/).click();
  await expect(paidBack(page)).toContainText("€5.00 of €9.00 marked as paid, €4.00 not marked");
  await close(page);
  await openTab(page, "Activity");
  await expect(page.getByText("Anna paid Ben €30.00 for “Dinner” and “Taxi”")).toBeVisible();
});

test("clearing the amount lets the next tick fill it in again", async ({ page }) => {
  const { group, owed } = await flat(page);
  await owed("Taxi", 900, "2026-05-02");
  await page.goto(`/groups/${group.id}`);
  await settle(page);
  await amount(page).fill("");
  await expect(amount(page)).toHaveValue("");
  await tap(page, /Taxi/, true);
  await expect(amount(page)).toHaveValue("9.00");
});

test("from an expense: settle this", async ({ page }) => {
  const { group, Anna, Ben, Cleo, owed } = await flat(page);
  for (let i = 1; i <= 9; i++) await owed(`Older ${i}`, 100 * i, `2026-04-0${i}`);
  await group.addExpense({ paidBy: { [Ben]: 3000, [Cleo]: 1500 }, among: [Anna, Ben, Cleo], cents: 4500, description: "Boat" });
  await page.goto(`/groups/${group.id}`);
  await row(page, /Boat/).click();
  // Only one's own part, and nothing about who has paid, because no payment says anything about it.
  await expect(paidBack(page).getByRole("listitem")).toHaveText([/You to Ben€10\.00Settle this/, /You to Cleo€5\.00Settle this/]);
  await expect(paidBack(page)).not.toContainText("marked");
  await paidBack(page).getByRole("button", { name: "Settle this" }).first().click();

  await expect(form(page).getByLabel("Who paid")).toHaveValue(Anna);
  await expect(form(page).getByLabel("Paid to")).toHaveValue(Ben);
  await expect(amount(page)).toHaveValue("10.00");
  await expect(tick(page, /Boat/)).toBeChecked();
  // The newest few. The one it's about is one of them, unlike below.
  await expect(choices(page)).toHaveText([/Boat/, /Older 9/, /Older 8/]);
  // For someone else there are others.
  await form(page).getByLabel("Paid to").selectOption(Cleo);
  await openParts(form(page));
  await expect(choices(page)).toHaveText([/Boat.*€5\.00/]);
  await expect(tick(page, /Boat/)).not.toBeChecked();
  await form(page).getByLabel("Paid to").selectOption(Ben);
  await expect(tick(page, /Boat/)).toBeChecked();
  await form(page).getByRole("button", { name: "Show all 10" }).click();
  await expect(choices(page)).toHaveCount(10);
  await form(page).getByRole("button", { name: "Record payment" }).click();
  await expect(form(page)).toBeHidden();
  expect(await saved(group)).toEqual([[1000, { Boat: 1000 }]]);

  // An older one is there too, because it's ticked.
  await row(page, /Older 1/).click();
  await paidBack(page).getByRole("button", { name: "Settle this" }).click();
  await expect(choices(page)).toHaveText([/Older 9/, /Older 8/, /Older 7/, /Older 1/]);
  await close(page);

  // Now there's something to say about everyone.
  await row(page, /Boat/).click();
  await expect(paidBack(page).getByRole("listitem")).toContainText(["€10.00 marked as paid", "€5.00, no payment marked for it"]);
  await expect(paidBack(page)).toContainText("People may have settled up in other ways: see Balances.");
});

test("a group that settles with plain payments isn't told that anything is still owed", async ({ page }) => {
  const { group, Anna, Ben, owed } = await flat(page);
  await owed("Dinner", 2500, "2026-05-01");
  await group.addPayment(Anna, Ben, 2500);
  await page.goto(`/groups/${group.id}`);
  await expectBalance(page, "You're settled up");
  await expect(row(page, /Dinner/)).not.toContainText("paid back");
  await row(page, /Dinner/).click();
  await expect(page.getByRole("dialog")).toContainText("You borrowed €25.00");
  await expect(paidBack(page)).toHaveCount(0);
  await expect(page.getByRole("dialog").getByRole("button", { name: "Settle this" })).toHaveCount(0);
  await close(page);
  // Someone can still say later what that payment was for.
  await editPayment(page, "You paid Ben");
  await tap(page, /Dinner/, true);
  await expect(amount(page)).toHaveValue("25.00");
  await form(page, "Edit payment").getByRole("button", { name: "Save" }).click();
  await expect(row(page, /Dinner/)).toContainText("Marked as paid back");

  // The taxi is settled by a plain payment and the cinema isn't, so only the group's balance is certain, and the form says so.
  await owed("Taxi", 900, "2026-05-02");
  await group.addPayment(Anna, Ben, 900);
  await owed("Cinema", 500, "2026-05-03");
  await refresh(page);
  await settle(page);
  await expect(amount(page)).toHaveValue("5.00");
  await expect(choices(page)).toHaveText([/Cinema.*€5\.00/, /Taxi.*€9\.00/]);
  const hint = form(page).getByText("€14.00 is more than you owe in all (€5.00), so some of it may be settled already.");
  await expect(hint).toBeVisible();
  await tap(page, /Cinema/, true);
  await expect(hint).toHaveCount(0);
});

for (const simplify of [true, false]) {
  test(`nor when they owe someone else, with simplified debts ${simplify ? "on" : "off"}`, async ({ page }) => {
    const { anna, group, Anna, Ben, Cleo, owed } = await flat(page);
    await anna.must("PATCH", group.path("/settings"), { simplify_debts: simplify });
    const dinner = await owed("Dinner", 1000, "2026-05-01");
    await group.addPayment(Anna, Ben, 1000);
    await group.addExpense({ paidBy: Cleo, among: [Anna], cents: 500, description: "Taxi" });
    await page.goto(`/groups/${group.id}`);
    await expectBalance(page, "You owe", "€5.00");
    await row(page, /Taxi/).click();
    await expect(paidBack(page).getByRole("button", { name: "Settle this" })).toBeVisible();
    await close(page);
    await row(page, /Dinner/).click();
    await expect(page.getByRole("dialog")).toContainText("You borrowed €10.00");
    await expect(paidBack(page)).toHaveCount(0);
    await close(page);

    // With part of it marked, it says what isn't, but not that it's open.
    const [plain] = (await group.state()).payments;
    await anna.must("PATCH", group.path(`/payments/${plain.id}`), payment(Anna, Ben, 1000, { [dinner]: 400 }));
    await refresh(page);
    await row(page, /Dinner/).click();
    await expect(paidBack(page)).toContainText("€4.00 of €10.00 marked as paid, €6.00 not marked");
    await expect(paidBack(page).getByRole("button")).toHaveCount(0);
  });
}

test("the form says so if an expense comes to more than someone owes in all", async ({ page }) => {
  const { group, Anna, Cleo, owed } = await flat(page);
  await owed("Rent", 12400, "2026-05-01");
  await group.addExpense({ paidBy: Anna, among: [Cleo], cents: 4000, description: "Boat" });
  await page.goto(`/groups/${group.id}`);
  await row(page, /Rent/).click();
  await paidBack(page).getByRole("button", { name: "Settle this" }).click();
  await expect(amount(page)).toHaveValue("124.00");
  await expect(form(page).getByText("€124.00 is more than you owe in all (€84.00), so some of it may be settled already.")).toBeVisible();
  // It has nothing to add to an amount that's really owed.
  await amount(page).fill("84");
  await expect(form(page).getByText("That's €40.00 less than what's open on it.")).toBeVisible();
  await expect(form(page).getByText(/may be settled already/)).toHaveCount(0);
  await amount(page).fill("84.01");
  await expect(form(page).getByText(/may be settled already/)).toBeVisible();
});

test.describe("a debt that Balances has go through someone else isn't doubted", () => {
  /** Anna paid Ben what Balances said, for Cleo's lunch. With the dinner after it, the two are even between themselves, and Balances has her pay Ben again. */
  async function routed(page: Page) {
    const { group, Anna, Ben, Cleo, owed } = await flat(page);
    await group.addExpense({ paidBy: Cleo, among: [Anna], cents: 1000, description: "Taxi" });
    await group.addExpense({ paidBy: Ben, among: [Cleo], cents: 1000, description: "Lunch" });
    await group.addPayment(Anna, Ben, 1000);
    const dinner = await owed("Dinner", 1000, "2026-05-01");
    return { group, Anna, Ben, dinner };
  }
  const doubt = (page: Page) => page.getByRole("dialog").getByText(/may be settled already/);

  test("in a new payment", async ({ page }) => {
    const { group } = await routed(page);
    await page.goto(`/groups/${group.id}`);
    await settle(page);
    await expect(amount(page)).toHaveValue("10.00");
    // It's there already, so there's nothing to suggest.
    await expect(use(page)).toHaveCount(0);
    await expect(choices(page)).toHaveText([/Dinner.*€10\.00/]);
    await expect(doubt(page)).toHaveCount(0);
    await tap(page, /Dinner/, true);
    await expect(doubt(page)).toHaveCount(0);
    await form(page).getByRole("button", { name: "Record payment" }).click();
    await expect(form(page)).toBeHidden();
    await expectBalance(page, "You're settled up");
  });

  test("when editing one", async ({ page }) => {
    const { group, Anna, Ben, dinner } = await routed(page);
    await group.addPayment(Anna, Ben, 1000, { [dinner]: 1000 });
    await page.goto(`/groups/${group.id}`);
    // Newest first.
    await editPayment(page, /You paid Ben For Dinner/);
    await expect(tick(page, /Dinner/)).toBeChecked();
    await expect(doubt(page)).toHaveCount(0);
    // Not only because of the amount.
    await amount(page).fill("");
    await expect(choices(page)).toHaveText([/Dinner.*€10\.00/]);
    await expect(doubt(page)).toHaveCount(0);
    await amount(page).fill("10.01");
    await expect(doubt(page)).toHaveCount(0);
    // Another expense does come to more, and it says that it's without this payment.
    await group.addExpense({ paidBy: Ben, among: [Anna], cents: 500, description: "Tea" });
    await group.addPayment(Anna, Ben, 500);
    await refresh(page);
    await tap(page, /Tea/, true);
    await expect(form(page, "Edit payment").getByText("€15.00 is more than you owe in all without this payment (€10.00), so some of it may be settled already.")).toBeVisible();
  });
});

test("changing and deleting afterwards", async ({ page }) => {
  const { anna, group, Anna, Ben, owed } = await flat(page);
  const dinner = await owed("Dinner", 2500, "2026-05-01");
  const taxi = await owed("Taxi", 900, "2026-05-02");
  const id = await group.addPayment(Anna, Ben, 3400, { [dinner]: 2500, [taxi]: 900 });
  await page.goto(`/groups/${group.id}`);

  // Only the note: what it's for isn't touched.
  await editPayment(page, "You paid Ben");
  const edit = form(page, "Edit payment");
  await expect(tick(page, /Dinner/)).toBeChecked();
  await expect(tick(page, /Taxi/)).toBeChecked();
  await edit.getByLabel("Note (optional)").fill("Cash");
  const sent = page.waitForRequest((r) => r.method() === "PATCH");
  await edit.getByRole("button", { name: "Save" }).click();
  expect((await sent).postDataJSON()).not.toHaveProperty("parts");
  await expect(page.getByText("For Dinner and Taxi · Cash")).toBeVisible();

  // Less money, then without the taxi.
  await editPayment(page, "You paid Ben");
  await amount(page).fill("26");
  await expect(choices(page)).toHaveText([/Taxi.*€1\.00 of €9\.00$/, /Dinner.*€25\.00$/]);
  await tap(page, /Taxi/, false);
  await expect(amount(page)).toHaveValue("26");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  expect(await saved(group)).toEqual([[2600, { Dinner: 2500 }]]);

  // The expense gets smaller.
  await row(page, /Dinner/).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await amount(page).fill("20");
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row(page, /Dinner/)).toContainText("Marked as paid back");
  await openTab(page, "Activity");
  await expect(page.getByText("The payment Anna → Ben of 26.00 EUR now covers 20.00 EUR of “Dinner”, not 25.00 EUR")).toBeVisible();

  // Then it's deleted, and the payment says so until it's back.
  await anna.must("DELETE", group.path(`/expenses/${dinner}`));
  await refresh(page);
  await openTab(page, "Expenses");
  await editPayment(page, "You paid Ben");
  await expect(edit.getByText("€20.00 was for “Dinner”, which is deleted. It counts again if that's restored.")).toBeVisible();
  await expect(choices(page)).toHaveText([/Taxi/]);
  await close(page);
  await openTab(page, "Activity");
  await page.getByRole("button", { name: "Restore" }).click();
  await openTab(page, "Expenses");
  await expect(row(page, /Dinner/)).toContainText("Marked as paid back");

  // Without the payment nothing is marked.
  await deletePayment(page, "You paid Ben");
  await expect(page.getByRole("main").getByRole("button", { name: /You paid Ben/ })).toHaveCount(0);
  await expect(row(page, /Dinner/)).not.toContainText("Marked as paid back");
  expect((await group.state()).payments.map((p) => p.id)).not.toContain(id);
});

test("someone else pays it while the form is open", async ({ page }) => {
  const { anna, group, Anna, Ben, owed } = await flat(page);
  const dinner = await owed("Dinner", 2500, "2026-05-01");
  await owed("Taxi", 900, "2026-05-02");
  await page.goto(`/groups/${group.id}`);
  await settle(page);
  await tap(page, /Dinner/, true);
  await tap(page, /Taxi/, true);
  await anna.must("POST", group.path("/payments"), payment(Anna, Ben, 1500, { [dinner]: 1500 }));
  await form(page).getByRole("button", { name: "Record payment" }).click();
  await expect(form(page).getByText(/What's open on these expenses has changed/)).toBeVisible();
  // The amount doesn't follow by itself, because they may have paid it. What's there now can be saved.
  await expect(amount(page)).toHaveValue("34.00");
  await expect(choices(page)).toHaveText([/Taxi.*€9\.00$/, /Dinner.*€10\.00$/]);
  await expect(changed(page)).toContainText("What's open on what you ticked changed from €34.00 to €19.00 after you opened this. The amount is still €34.00.");
  await changed(page).getByRole("button", { name: "Use €19.00" }).click();
  await expect(changed(page)).toHaveCount(0);
  await expect(amount(page)).toHaveValue("19.00");
  // And once it's gone altogether, that's said too.
  await anna.must("DELETE", group.path(`/expenses/${dinner}`));
  await refresh(page);
  await expect(form(page).getByText(/Something that was ticked isn't open any more/)).toBeVisible();
  await expect(amount(page)).toHaveValue("19.00");
  await changed(page).getByRole("button", { name: "Use €9.00" }).click();
  await expect(amount(page)).toHaveValue("9.00");
  await form(page).getByRole("button", { name: "Record payment" }).click();
  await expect(form(page)).toBeHidden();
  // Nothing else, such as the one that was refused.
  expect(await saved(group)).toEqual([
    [900, { Taxi: 900 }],
    [1500, {}],
  ]);
});

test("someone else records the same payment while the form is open: the amount nobody typed stays, and it's not paid off twice", async ({ page }) => {
  const { group, Anna, Ben, owed } = await flat(page);
  const boat = await owed("Boat", 50000, "2026-05-01");
  await owed("House", 123450, "2026-05-02");
  await page.goto(`/groups/${group.id}`);
  await settle(page);
  await tap(page, /Boat/, true);
  await expect(amount(page)).toHaveValue("500.00");
  await group.addPayment(Anna, Ben, 50000, { [boat]: 50000 });
  await refresh(page);
  await expect(recorded(page)).toHaveText("€500.00 from you to Ben was recorded after you opened this. Only record it again if it was paid twice.");
  await expect(changed(page)).toHaveCount(0);
  await expect(amount(page)).toHaveValue("500.00");
  // If it really was, it isn't for the Boat again.
  await form(page).getByRole("button", { name: "Record payment again" }).click();
  await expect(form(page)).toBeHidden();
  expect(await saved(group)).toEqual([
    [50000, {}],
    [50000, { Boat: 50000 }],
  ]);

  // Two equal ones in a row by the same person aren't the same payment, even if the group is only loaded again once the second form is open.
  await page.setViewportSize({ width: 1280, height: 900 });
  const twice = async () => {
    await another(page);
    await form(page).getByLabel("Paid to").selectOption(Ben);
    await amount(page).fill("3");
  };
  await twice();
  const letGo = await holdNext(page, "GET", "/state");
  await form(page).getByRole("button", { name: "Record payment" }).click();
  await expect(form(page)).toBeHidden();
  await twice();
  await letGo();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(recorded(page)).toHaveCount(0);
});

for (const simplify of [true, false]) {
  /** Anna owes Ben 60 and Ben owes Cleo 20, so with simplified debts Anna owes Ben 40 and Cleo 20. */
  const three = async (page: Page) => {
    const world = await flat(page);
    const { anna, group, Ben, Cleo, owed } = world;
    await anna.must("PATCH", group.path("/settings"), { simplify_debts: simplify });
    await owed("House", 6000, "2026-05-01");
    const boat = await group.addExpense({ paidBy: Cleo, among: [Ben], cents: 2000, description: "Boat" });
    return { ...world, boat };
  };
  test(`the notice says what Balances says, ${simplify ? "with" : "without"} simplified debts`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    const { group, Ben, boat, owed, anna, Cleo } = await three(page);
    const [before, more, alone] = simplify ? ["40.00", "45.00", "65.00"] : ["60.00", "65.00", "65.00"];
    await page.goto(`/groups/${group.id}`);
    await openTab(page, "Balances");
    await page.getByRole("button", { name: "Settle", exact: true }).first().click();
    await openParts(form(page));
    await expect(form(page).getByLabel("Paid to")).toHaveValue(Ben);
    await expect(amount(page)).toHaveValue(before);
    await owed("Snacks", 500, "2026-05-02");
    await refresh(page);
    await expect(use(page)).toHaveText(`You owe Ben €${more}. Use this amount`);
    await expect(changed(page)).toContainText(`What you owe Ben changed from €${before} to €${more} after you opened this. The amount is still €${before}.`);
    // Between the amount and the expenses, where it's seen.
    await expect(changed(page)).toBeInViewport({ ratio: 1 });
    const top = async (l: Locator) => (await l.boundingBox())!.y;
    expect(await top(amount(page))).toBeLessThan(await top(changed(page)));
    expect(await top(changed(page))).toBeLessThan(await top(choices(page).first()));
    await changed(page)
      .getByRole("button", { name: `Use €${more}` })
      .click();
    await expect(amount(page)).toHaveValue(more);
    await expect(use(page)).toHaveCount(0);
    await expect(changed(page)).toHaveCount(0);

    // Between the other two, but with simplified debts it changes this one as well.
    await anna.must("DELETE", group.path(`/expenses/${boat}`));
    await refresh(page);
    if (simplify) {
      await expect(use(page)).toHaveText(`You owe Ben €${alone}. Use this amount`);
      await expect(changed(page)).toContainText(`What you owe Ben changed from €${more} to €${alone} after`);
    } else {
      await expect(use(page)).toHaveCount(0);
      await expect(changed(page)).toHaveCount(0);
    }
    await expect(amount(page)).toHaveValue(more);

    // With simplified debts all of it goes to Cleo instead.
    await group.addExpense({ paidBy: Cleo, among: [Ben], cents: 6500, description: "Boat" });
    await refresh(page);
    if (simplify) {
      await expect(changed(page)).toHaveText(`Balances no longer says that you owe Ben anything. The amount is still €${more}.`);
      await expect(use(page)).toHaveCount(0);
    } else {
      await expect(use(page)).toHaveCount(0);
      await expect(changed(page)).toHaveCount(0);
      await amount(page).fill("1");
      await expect(use(page)).toHaveText(`You owe Ben €${alone}. Use this amount`);
    }
  });

  test(`two people who share an open expense, but owe each other nothing in Balances, get no notice, ${simplify ? "with" : "without"} simplified debts`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const { group, Anna, Ben, Cleo } = await three(page);
    // Now Ben is even with the group, though not with either of them.
    await group.addExpense({ paidBy: Cleo, among: [Ben], cents: 4000, description: "Tent" });
    const elsewhere = async () => {
      await group.addExpense({ paidBy: Anna, among: [Cleo], cents: 500, description: "Taxi" });
      await refresh(page);
      await expect(page.getByRole("main").getByText("Taxi").first()).toBeAttached();
    };
    await page.goto(`/groups/${group.id}`);
    await another(page);
    await form(page).getByLabel("Paid to").selectOption(Ben);
    await expect(use(page)).toHaveCount(simplify ? 0 : 1);
    await amount(page).fill("30");
    await elsewhere();
    await expect(changed(page)).toHaveCount(0);
    await amount(page).fill("");
    await tap(page, /House/, true);
    await expect(amount(page)).toHaveValue("60.00");
    await elsewhere();
    await expect(changed(page)).toHaveCount(0);
    await tap(page, /House/, false);
    await amount(page).fill("30");
    await elsewhere();
    await expect(changed(page)).toHaveCount(0);
    await expect(form(page)).not.toContainText("€0.00");
    // Once it's paid off, that's what it says.
    await tap(page, /House/, true);
    await group.addPayment(Anna, Ben, 6000);
    const [{ id }] = (await group.state()).expenses.filter((e) => e.description === "House");
    await group.owner.must("DELETE", group.path(`/expenses/${id}`));
    await refresh(page);
    await expect(changed(page)).toHaveText("Nothing is open any more on what you ticked. The amount is still €30.00.");
  });
}

test("the same between two others, and when someone pays the viewer", async ({ page }) => {
  const { anna, group, Anna, Ben, Cleo } = await flat(page);
  const add = async (paidBy: string, by: string, cents: number, description: string) => group.addExpense({ paidBy, among: [by], cents, description });
  const boat = await add(Cleo, Ben, 5000, "Boat");
  await add(Cleo, Ben, 700, "Taxi");
  const tent = await add(Anna, Ben, 4000, "Tent");
  await anna.must("PATCH", group.path("/settings"), { simplify_debts: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/groups/${group.id}`);
  const open = async (to: string) => {
    await another(page);
    await form(page).getByLabel("Who paid").selectOption(Ben);
    await form(page).getByLabel("Paid to").selectOption(to);
  };
  await open(Cleo);
  await tap(page, /Boat/, true);
  await expect(amount(page)).toHaveValue("50.00");
  await anna.must("PUT", group.path(`/expenses/${boat}`), expense({ paidBy: Cleo, among: [Ben], cents: 6000, description: "Boat" }));
  await refresh(page);
  await expect(changed(page)).toContainText("What's open on what you ticked changed from €50.00 to €60.00");
  await expect(amount(page)).toHaveValue("50.00");
  await group.addPayment(Ben, Cleo, 5000);
  await refresh(page);
  await expect(recorded(page)).toHaveText("€50.00 from Ben to Cleo was recorded after you opened this. Only record it again if it was paid twice.");
  await tap(page, /Boat/, false);
  await amount(page).fill("4");
  await group.addPayment(Ben, Cleo, 100);
  await refresh(page);
  await expect(changed(page)).toContainText("What Ben owes Cleo changed from €17.00 to €16.00 after you opened this. The amount is still €4.00.");
  page.once("dialog", (d) => d.accept());
  await form(page).getByRole("button", { name: "Cancel" }).click();

  await open(Anna);
  await tap(page, /Tent/, true);
  await tap(page, /Tent/, false);
  await amount(page).fill("40");
  await group.addPayment(Ben, Anna, 1000, { [tent]: 1000 });
  await refresh(page);
  await expect(changed(page)).toContainText("What Ben owes you changed from €40.00 to €30.00 after you opened this. The amount is still €40.00.");
  await group.addPayment(Ben, Anna, 4000);
  await refresh(page);
  await expect(recorded(page)).toHaveText("€40.00 from Ben to you was recorded after you opened this. Only record it again if it was paid twice.");
});

/** Anna is about to pay the Boat, 500 euros, which someone changes to 900 meanwhile. */
async function boatChanges(page: Page) {
  const world = await flat(page);
  const boat = await world.owed("Boat", 50000, "2026-05-01");
  await world.owed("House", 123450, "2026-05-02");
  const setBoat = (cents: number) => world.anna.must("PUT", world.group.path(`/expenses/${boat}`), expense({ paidBy: world.Ben, among: [world.Anna], cents, description: "Boat" }));
  await page.goto(`/groups/${world.group.id}`);
  await settle(page);
  await tap(page, /Boat/, true);
  await setBoat(90000);
  await refresh(page);
  await expect(changed(page)).toBeInViewport({ ratio: 1 });
  return { ...world, setBoat };
}

test.describe("when saving fails with a notice there, the error is what's seen:", () => {
  const cases = {
    "the server has a problem": {
      says: "Database is down.",
      notice: "to €900.00",
      fail: (page: Page) => page.route("**/payments", (r) => r.fulfill({ status: 500, json: { error: "Database is down." } })),
    },
    "what's open has changed again": {
      says: "What's open on these expenses has changed",
      notice: "to €300.00",
      fail: (_: Page, setBoat: (cents: number) => Promise<unknown>) => setBoat(30000),
    },
    "there's no connection": {
      says: "There's no connection. Try again once you're online.",
      notice: "to €900.00",
      fail: (page: Page) => page.route("**/payments", (r) => r.abort()),
    },
  };
  for (const [name, { says, notice, fail }] of Object.entries(cases))
    test(name, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 560 });
      const { setBoat } = await boatChanges(page);
      await fail(page, setBoat);
      const note = form(page).getByLabel("Note (optional)");
      const scroller = form(page).locator(".overflow-y-auto");
      const error = form(page).locator("form > :last-child").filter({ hasText: says });
      await note.fill("Cash");
      // The buttons under the amount go a moment later.
      await expect(form(page).getByRole("button", { name: "Plus" })).toHaveCount(0);
      await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      const before = await scroller.evaluate((el) => el.scrollTop);
      expect(before).toBeGreaterThan(100);
      await note.press("Enter");
      await expect(error).toBeInViewport({ ratio: 0.95 });
      await expect(changed(page)).toContainText(notice);
      await expect(changed(page)).not.toBeInViewport({ ratio: 1 });
      await expect(note).toBeFocused();
      // Nor does loading the group again bring the notice back into view.
      await refresh(page);
      await twoFrames(page);
      await expect(error).toBeInViewport({ ratio: 0.95 });
      expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(before);
    });
});

test("a notice stays while it's being saved, and the same error is scrolled to again", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 560 });
  await boatChanges(page);
  const note = form(page).getByLabel("Note (optional)");
  const scroller = form(page).locator(".overflow-y-auto");
  const letGo = await holdNext(page, "POST", "/payments");
  await note.press("Enter");
  await expect(form(page).getByRole("button", { name: "Saving…" })).toBeVisible();
  await expect(changed(page).getByRole("button", { name: "Use €900.00" })).toBeDisabled();
  await letGo();
  await expect(form(page)).toBeHidden();

  await page.getByRole("button", { name: "Settle", exact: true }).click();
  await amount(page).fill("0");
  for (let i = 0; i < 2; i++) {
    await scroller.evaluate((el) => el.scrollTo(0, 0));
    await form(page).getByRole("button", { name: "Record payment" }).click();
    await expect(form(page).getByText("Enter an amount greater than zero.")).toBeInViewport({ ratio: 0.95 });
  }
});

for (const [width, height] of [
  [375, 560],
  [375, 700],
  [375, 1000],
  [1280, 900],
])
  for (const anchoring of [true, false])
    test(`the expenses stay where they are when a tick adds or removes a notice, at ${width} x ${height}${anchoring ? "" : ", without scroll anchoring"}`, async ({ page }) => {
      const { group, Anna, Ben } = await boatChanges(page);
      await page.setViewportSize({ width, height });
      // Safari may not have it.
      if (!anchoring) await page.addStyleTag({ content: "* { overflow-anchor: none !important; }" });
      await group.addPayment(Anna, Ben, 123450);
      await refresh(page);
      await expect(form(page).getByRole("button", { name: "You owe Ben €900.00. Use this amount" })).toHaveCount(1);
      const scroller = form(page).locator(".overflow-y-auto");
      const tops = () => choices(page).evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().top));
      /** Tap one with the form scrolled this far, and see whether the rows moved. */
      const stays = async (name: RegExp, checked: boolean, notice: Locator | null, scroll: number) => {
        await scroller.evaluate((el, y) => el.scrollTo(0, y), scroll);
        // Scrolls to it if it has to, as the real one would.
        await choices(page).filter({ hasText: name }).click({ trial: true });
        const before = await tops();
        await tap(page, name, checked);
        await expect(form(page).getByRole("status")).toHaveCount(notice ? 1 : 0);
        if (notice) await expect(notice).toHaveCount(1);
        // The buttons under the amount go a moment later, the first time.
        if (scroll === 0) await expect(form(page).getByRole("button", { name: "Plus" })).toHaveCount(0);
        await twoFrames(page);
        for (const [i, top] of (await tops()).entries()) expect(Math.abs(top - before[i]), `${name} ${checked} ${scroll}: ${before[i]} to ${top}`).toBeLessThan(1.5);
      };
      await expect(changed(page)).toHaveCount(1);
      await stays(/Boat/, false, null, 0);
      for (const scroll of [0, 60, 9999]) {
        // The same amount as the payment that was recorded.
        await stays(/House/, true, recorded(page), scroll);
        await stays(/House/, false, null, scroll);
      }
      // What's left empty for that goes again once there's no need for it.
      await stays(/House/, true, recorded(page), 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });

for (const label of ["Paid to", "Who paid"])
  test(`the form isn't left shorter for another pair of people: ${label}`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 1000 });
    const { group, owed, Cleo } = await flat(page);
    await owed("Boat", 50000, "2026-05-01");
    await page.goto(`/groups/${group.id}`);
    await settle(page);
    await amount(page).fill("1.00");
    const scroller = form(page).locator(".overflow-y-auto");
    const heights = () => scroller.evaluate((el) => ({ set: el.style.maxHeight, hidden: el.scrollHeight - el.clientHeight }));
    // What this says below the list would push it up, because the form stands on the bottom of the screen.
    await tap(page, /Boat/, true);
    await expect(form(page).getByText("less than what's open on it")).toBeVisible();
    await expect.poll(async () => (await heights()).set).toMatch(/px$/);
    await form(page).getByLabel(label).selectOption(Cleo);
    await expect.poll(heights).toEqual({ set: "", hidden: 0 });
  });

test("what's ticked can't be changed while it's being saved, and an answer after closing leaves the next form alone", async ({ page }) => {
  const { group, owed } = await flat(page);
  await owed("Dinner", 2500, "2026-05-01");
  await owed("Taxi", 900, "2026-05-02");
  await page.goto(`/groups/${group.id}`);
  await row(page, /Taxi/).click();
  await paidBack(page).getByRole("button", { name: "Settle this" }).click();
  const letGo = await holdNext(page, "POST", "/payments");
  await form(page).getByRole("button", { name: "Record payment" }).click();
  await expect(form(page).getByRole("button", { name: "Saving…" })).toBeVisible();
  for (const name of [/Dinner/, /Taxi/]) await expect(tick(page, name)).toBeDisabled();
  const asked = page.waitForEvent("dialog").then(async (d) => {
    await d.accept();
    return d.message();
  });
  await close(page);
  expect(await asked).toBe("This is still being saved. Close it anyway? If that fails, what you entered will be lost.");

  await row(page, /Dinner/).click();
  await paidBack(page).getByRole("button", { name: "Settle this" }).click();
  await letGo();
  await expect(form(page)).toBeVisible();
  await expect(tick(page, /Dinner/)).toBeChecked();
  await expect(amount(page)).toHaveValue("25.00");
  await expect(choices(page)).toHaveText([/Dinner/]);
  await form(page).getByRole("button", { name: "Record payment" }).click();
  await expect(form(page)).toBeHidden();
  expect((await saved(group)).toSorted((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
    [900, { Taxi: 900 }],
    [2500, { Dinner: 2500 }],
  ]);
});
