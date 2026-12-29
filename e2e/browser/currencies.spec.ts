import type { Locator, Page } from "@playwright/test";
import { expect, expectPaid, holdNext, INTERCEPT, openMore, openSplit, openTab, signInAs, test, twoFrames } from "../support/browser";
import { setRate, timesAsked } from "../support/fake-rates";
import { expense, itemized, newGroup, newUser, paidIn } from "../support/fixtures";
import { photoOf, receipt } from "../support/receipts";

test.use(INTERCEPT);
// Every test has its own days, because the app keeps the rates it found.

async function trip(page: Page) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Thailand", currency: "INR", people: ["Ben", "Cleo"] });
  await signInAs(page, anna);
  const saved = async () => (await group.state()).expenses[0];
  return { anna, group, saved, ...group.people } as { anna: typeof anna; group: typeof group; saved: typeof saved; Anna: string; Ben: string; Cleo: string };
}
const dialog = (page: Page) => page.getByRole("dialog");
const field = (form: Locator, name: string) => form.getByLabel(name, { exact: true });
/** Its label has all the options in it, so it can't be found by that. */
const choice = (form: Locator, name: string) => form.getByRole("combobox", { name, exact: true });
const button = (form: Locator, name: string) => form.getByRole("button", { name, exact: true });
/** Ignores that some spaces are ones that don't break. */
const text = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s"));

/** Start an expense of that day, in baht. */
async function inBaht(page: Page, groupId: string, day: string, amount = "1000.50") {
  await page.goto(`/groups/${groupId}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = dialog(page);
  await field(form, "Description").fill("Dinner");
  await field(form, "Date").fill(day);
  await field(form, "Amount (INR)").fill(amount);
  await choice(form, "Currency").selectOption("THB");
  await openSplit(form);
  return form;
}
const rate = (form: Locator) => field(form, "1 THB in INR");
const total = (form: Locator) => field(form, "Total in INR");
const source = (form: Locator) => form.getByText("The rate is from Frankfurter");
const save = async (form: Locator) => {
  await button(form, "Save").click();
  await expect(form).toBeHidden();
};
const openDetails = (page: Page, name: RegExp) => page.getByRole("main").getByRole("button", { name }).click();

for (const [device, size] of [
  ["a phone", { width: 375, height: 740 }],
  ["a computer", { width: 1280, height: 900 }],
] as const)
  test(`add one on ${device}, see it in the list and its details, and change something else`, async ({ page }) => {
    await page.setViewportSize(size);
    const day = size.width === 375 ? "2026-02-01" : "2026-02-02";
    await setRate("THB", "INR", day, { rate: 2.7261, date: "2026-01-30" });
    const { group, saved, Anna } = await trip(page);
    const form = await inBaht(page, group.id, day);
    // What was typed stays, and is in baht now.
    await expect(field(form, "Amount (THB)")).toHaveValue("1000.50");
    await expect(rate(form)).toHaveValue("2.7261");
    await expect(total(form)).toHaveValue("2727.46");
    await expect(source(form)).toContainText("for Jan 30, 2026");
    await expect(form.getByText("₹909.16")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    expect(await form.evaluate((d) => [...d.querySelectorAll("*")].some((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === "auto"))).toBe(false);
    await save(form);
    expect(await saved()).toMatchObject({
      amount_cents: 272_746,
      original: { currency: "THB", amount: 100_050, rate: "2.7261", rate_date: "2026-01-30" },
      payers: [{ member_id: Anna, original_amount: 100_050 }],
    });

    const row = page.getByRole("main").getByRole("button", { name: /Dinner/ });
    await expect(row).toContainText(text("You paid ₹2,727.46 · THB 1,000.50"));
    await row.click();
    await expect(dialog(page).getByText(text("THB 1,000.50 at 1 THB = 2.7261 INR, entered as the rate for Jan 30, 2026"))).toBeVisible();

    // Another rate is known by now. Nobody asked for it.
    await setRate("THB", "INR", day, { rate: 3 });
    await button(dialog(page), "Edit").click();
    await expect(choice(dialog(page), "Currency")).toHaveValue("THB");
    await expect(field(dialog(page), "Amount (THB)")).toHaveValue("1000.50");
    await expect(rate(dialog(page))).toHaveValue("2.7261");
    // Whoever saved it said so. Where it came from isn't known.
    await expect(dialog(page).getByText("It was saved as the rate for Jan 30, 2026.")).toBeVisible();
    await expect(source(dialog(page))).toHaveCount(0);
    await field(dialog(page), "Description").fill("Lunch");
    await save(dialog(page));
    expect(await saved()).toMatchObject({ description: "Lunch", amount_cents: 272_746, original: { rate: "2.7261", rate_date: "2026-01-30" } });
    expect(await timesAsked("THB", "INR", day)).toBe(1);
  });

test("a group that only uses its own currency sees nothing new but the choice", async ({ page }) => {
  const { group } = await trip(page);
  await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben] });
  await page.goto(`/groups/${group.id}`);
  await openDetails(page, /Dinner/);
  await expect(dialog(page)).not.toContainText("Frankfurter");
  await button(dialog(page), "Edit").click();
  await expect(choice(dialog(page), "Currency")).toHaveValue("INR");
  await expect(dialog(page).getByText(/Frankfurter|exchange rate/i)).toHaveCount(0);
  await expect(dialog(page).getByRole("textbox", { name: /Total in|1 .* in/ })).toHaveCount(0);
});

test("what the bank took: the total or the rate can be corrected, and the other one follows", async ({ page }) => {
  const day = "2026-02-03";
  await setRate("THB", "INR", day, { rate: 2.7261 });
  const { group, saved } = await trip(page);
  const form = await inBaht(page, group.id, day, "1000");
  await expect(total(form)).toHaveValue("2726.10");
  await total(form).fill("2790.37");
  await expect(rate(form)).toHaveValue("2.79037");
  await expect(source(form)).toHaveCount(0);
  await expect(form.getByText("Frankfurter has 2.7261 for Feb 3, 2026.")).toBeVisible();
  // The total is what's known, so it stays when the amount is corrected.
  await field(form, "Amount (THB)").fill("1001");
  await expect(total(form)).toHaveValue("2790.37");
  await field(form, "Amount (THB)").fill("1000");
  await save(form);
  expect(await saved()).toMatchObject({ amount_cents: 279_037, original: { rate: "2.79037", rate_date: null } });
  await openDetails(page, /Dinner/);
  await expect(dialog(page).getByText(text("THB 1,000.00 at 1 THB = 2.79037 INR"))).toBeVisible();
  await expect(dialog(page).getByText(/as the rate for/)).toHaveCount(0);

  await button(dialog(page), "Edit").click();
  await expect(total(form)).toHaveValue("2790.37");
  await rate(form).fill("83,245");
  await expect(form.getByText("“83,245” could mean two different rates. Type 83.245 or 83245.")).toBeVisible();
  await button(form, "Save").click();
  await expect(form.getByText("“83,245” could mean two different rates. Type 83.245 or 83245.")).toHaveCount(2);
  await rate(form).fill("2,8");
  await expect(total(form)).toHaveValue("2800.00");
  await save(form);
  expect(await saved()).toMatchObject({ amount_cents: 280_000, original: { rate: "2.8" } });
});

test("another day offers its rate, but only uses it if someone says so", async ({ page }) => {
  const [first, second] = ["2026-02-04", "2026-02-05"];
  await setRate("THB", "INR", first, { rate: 2.7 });
  await setRate("THB", "INR", second, { rate: 2.9 });
  const { group, saved } = await trip(page);
  const form = await inBaht(page, group.id, first);
  await expect(rate(form)).toHaveValue("2.7");
  await field(form, "Date").fill(second);
  await expect(form.getByText("Frankfurter has 2.9 for Feb 5, 2026.")).toBeVisible();
  await expect(rate(form)).toHaveValue("2.7");
  await expect(source(form)).toContainText("Feb 4, 2026");
  await save(form);
  expect(await saved()).toMatchObject({ expense_date: second, original: { rate: "2.7", rate_date: first } });

  // The same when it's changed later.
  await openDetails(page, /Dinner/);
  await button(dialog(page), "Edit").click();
  await field(form, "Date").fill(first);
  await expect(rate(form)).toHaveValue("2.7");
  await field(form, "Date").fill("2026-02-06");
  await setRate("THB", "INR", "2026-02-06", { rate: 2.8 });
  await button(form, "Use 2.8").click();
  await expect(rate(form)).toHaveValue("2.8");
  await expect(source(form)).toContainText("Feb 6, 2026");
  await save(form);
  expect(await saved()).toMatchObject({ amount_cents: 280_140, original: { rate: "2.8", rate_date: "2026-02-06" } });
});

test("without the service the rate can be typed, and it can be asked again", async ({ page }) => {
  const day = "2026-02-07";
  await setRate("THB", "INR", day, { status: 500 }, { rate: 2.7 });
  const { group, saved } = await trip(page);
  const form = await inBaht(page, group.id, day);
  await expect(form.getByText("The exchange rate couldn't be looked up right now. You can type it.")).toBeVisible();
  await button(form, "Save").click();
  await expect(form.getByText("Enter the exchange rate, or what it came to in INR.")).toBeVisible();
  await rate(form).fill("2.5");
  await expect(total(form)).toHaveValue("2501.25");
  // An answer that comes by now is only offered.
  await button(form, "Try again").click();
  await expect(button(form, "Use 2.7")).toBeVisible();
  await expect(rate(form)).toHaveValue("2.5");
  await save(form);
  expect(await saved()).toMatchObject({ amount_cents: 250_125, original: { rate: "2.5", rate_date: null } });

  // It has nothing for that one, so asking again wouldn't help.
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await choice(form, "Currency").selectOption("LAK");
  await expect(form.getByText("There's no exchange rate for LAK to look up on that day. You can type it.")).toBeVisible();
  await expect(button(form, "Try again")).toHaveCount(0);
});

test("saving doesn't wait for a slow answer", async ({ page }) => {
  const day = "2026-02-08";
  const { group, saved } = await trip(page);
  const letGo = await holdNext(page, "GET", "/rate");
  const form = await inBaht(page, group.id, day);
  await expect(form.getByText("Looking up the exchange rate for Feb 8, 2026…")).toBeVisible();
  await rate(form).fill("2.6");
  await save(form);
  expect(await saved()).toMatchObject({ original: { rate: "2.6", rate_date: null } });
  void letGo().catch(() => {}); // The page doesn't wait for it any more.
});

test("an answer for another currency or day than the one that's chosen by then is dropped", async ({ page }) => {
  const [first, second] = ["2026-02-09", "2026-02-10"];
  await setRate("THB", "INR", first, { rate: 2.1 });
  await setRate("THB", "INR", second, { rate: 2.2 });
  await setRate("JPY", "INR", second, { rate: 0.6 });
  const { group } = await trip(page);
  // These come back, but only once the last one has been asked for.
  const held: (() => Promise<void>)[] = [];
  await page.route("**/rate?*", async (route) => {
    const reply = await route.fetch();
    held.push(() => route.fulfill({ response: reply }).catch(() => {}));
  });
  const form = await inBaht(page, group.id, first);
  await expect.poll(() => held.length).toBe(1);
  await field(form, "Date").fill(second);
  await expect.poll(() => held.length).toBe(2);
  await choice(form, "Currency").selectOption("JPY");
  await expect.poll(() => held.length).toBe(3);
  const yen = field(form, "1 JPY in INR");
  await held[0]();
  await held[1]();
  await twoFrames(page);
  await expect(yen).toHaveValue("");
  await expect(form.getByText("Looking up the exchange rate for Feb 10, 2026…")).toBeVisible();
  await held[2]();
  await expect(yen).toHaveValue("0.6");
  await expect(form.getByText(/Frankfurter has/)).toHaveCount(0);
});

test.describe("split", () => {
  /** With 2.7261 rupees for a baht. */
  async function filled(page: Page, day: string, amount?: string) {
    await setRate("THB", "INR", day, { rate: 2.7261 });
    const world = await trip(page);
    const form = await inBaht(page, world.group.id, day, amount);
    await expect(rate(form)).toHaveValue("2.7261");
    const shares = async () => Object.fromEntries((await world.saved()).splits.map((s) => [s.member_id, s.share_cents]));
    return { ...world, form, shares };
  }

  test("by exact amounts, with several payers, all in what the receipt is in", async ({ page }) => {
    const { form, saved, shares, Anna, Ben, Cleo } = await filled(page, "2026-02-11", "1000");
    await choice(form, "Paid by").selectOption("several");
    await field(form, "Anna paid").fill("333.33");
    await field(form, "Ben paid").fill("666.67");
    await button(form, "Exact").click();
    await field(form, "Anna exact").fill("333.33");
    await expect(form.getByText(text("THB 666.67 left"))).toBeVisible();
    await field(form, "Ben exact").fill("333.33");
    await form.getByRole("button", { name: text("Give the remaining THB 333.34 to Cleo") }).click();
    await expect(field(form, "Cleo exact")).toHaveValue("333.34");
    // What that is in rupees is next to it.
    await expect(form.getByText("₹908.72")).toBeVisible();
    await save(form);
    expect(await saved()).toMatchObject({
      amount_cents: 272_610,
      payers: [
        { member_id: Ben, paid_cents: 181_741, original_amount: 66_667 },
        { member_id: Anna, paid_cents: 90_869, original_amount: 33_333 },
      ],
    });
    expect(await shares()).toEqual({ [Anna]: expect.any(Number), [Ben]: expect.any(Number), [Cleo]: 90_872 });

    await openDetails(page, /Dinner/);
    await expectPaid(dialog(page), "Ben ₹1,817.41 THB 666.67");
    await expect(dialog(page).getByText(text("THB 333.34"))).toBeVisible();
    const before = await saved();
    await button(dialog(page), "Edit").click();
    await expect(field(form, "Ben paid")).toHaveValue("666.67");
    await expect(field(form, "Cleo exact")).toHaveValue("333.34");
    await save(form);
    expect({ ...(await saved()), updated_at: before.updated_at }).toEqual(before);
  });

  test("by percent and by shares", async ({ page }) => {
    const { form, saved, shares, Anna, Ben } = await filled(page, "2026-02-12", "100");
    await button(form, "Percent").click();
    await field(form, "Anna percent").fill("33.3");
    await field(form, "Ben percent").fill("66.7");
    await expect(form.getByText("₹181.83")).toBeVisible();
    await save(form);
    expect((await saved()).amount_cents).toBe(27_261);
    expect(await shares()).toEqual({ [Anna]: 9078, [Ben]: 18_183 });

    await openDetails(page, /Dinner/);
    await button(dialog(page), "Edit").click();
    await button(form, "Shares").click();
    await field(form, "Anna shares").fill("2");
    await field(form, "Ben shares").fill("1");
    await expect(form.getByText("₹181.74")).toBeVisible();
    await save(form);
    expect(await shares()).toEqual({ [Anna]: 18_174, [Ben]: 9087 });
  });

  test("by item, with the prices on the bill", async ({ page }) => {
    const { form, saved, shares, Anna, Ben } = await filled(page, "2026-02-13", "");
    await button(form, "By item").click();
    await field(form, "Item 1 name").fill("Curry");
    await field(form, "Item 1 amount").fill("180");
    await button(form.getByRole("group", { name: /^Who had Item 1/ }), "Anna").click();
    await button(form, "Add item").click();
    await field(form, "Item 2 name").fill("Beer");
    await field(form, "Item 2 amount").fill("120");
    await button(form.getByRole("group", { name: /^Who had Item 2/ }), "Ben").click();
    await field(form, "Tip").fill("30");
    await expect(field(form, "Amount (THB)")).toHaveValue("330.00");
    await expect(total(form)).toHaveValue("899.61");
    const owes = form.getByRole("list", { name: "What each person owes" });
    await expect(owes).toContainText("₹539.77");
    await expect(owes).toContainText("₹359.84");
    // Without a rate, there's no telling what that is in rupees.
    await rate(form).fill("");
    await expect(form.getByText("To see what each person owes: Enter the exchange rate.")).toBeVisible();
    await button(form, "Use 2.7261").click();
    await save(form);
    expect(await shares()).toEqual({ [Anna]: 53_977, [Ben]: 35_984 });

    await openDetails(page, /Dinner/);
    const listed = dialog(page).getByRole("region", { name: "Items" });
    await expect(listed).toContainText(text("THB 180.00"));
    await expect(listed).toContainText(text("THB 30.00"));
    const before = await saved();
    await button(dialog(page), "Edit").click();
    await expect(field(form, "Item 2 amount")).toHaveValue("120.00");
    await expect(field(form, "Tip")).toHaveValue("30.00");
    await save(form);
    expect({ ...(await saved()), updated_at: before.updated_at }).toEqual(before);
  });
});

test("yen have no decimals, and dinars have three", async ({ page }) => {
  const day = "2026-02-14";
  await setRate("JPY", "INR", day, { rate: 0.57283 });
  await setRate("KWD", "INR", day, { rate: 298.01 });
  const { group, saved } = await trip(page);
  const form = await inBaht(page, group.id, day, "12.50");
  await choice(form, "Currency").selectOption("JPY");
  await expect(field(form, "1 JPY in INR")).toHaveValue("0.57283");
  await button(form, "Save").click();
  await expect(form.getByText("This currency has no decimals.")).toBeVisible();
  await field(form, "Amount (JPY)").fill("1500");
  await expect(total(form)).toHaveValue("859.25");
  await choice(form, "Currency").selectOption("KWD");
  await field(form, "Amount (KWD)").fill("12.345");
  await expect(total(form)).toHaveValue("3678.93");
  await save(form);
  expect(await saved()).toMatchObject({ amount_cents: 367_893, original: { currency: "KWD", amount: 12_345 } });
});

test("what was paid always has all its decimals, also where browsers leave them out", async ({ page }) => {
  const day = "2026-02-18";
  await setRate("HUF", "INR", day, { rate: 0.25 });
  await setRate("IQD", "INR", day, { rate: 0.07 });
  const { anna, group } = await trip(page);
  const form = await inBaht(page, group.id, day, "20");
  await choice(form, "Currency").selectOption("HUF");
  await expect(field(form, "1 HUF in INR")).toHaveValue("0.25");
  await button(form, "By item").click();
  await field(form, "Item 1 name").fill("Lángos");
  await field(form, "Item 1 amount").fill("10 + 2.50");
  await expect(form.getByText(text("= HUF 12.50"))).toBeVisible();
  await button(form.getByRole("group", { name: /^Who had Item 1/ }), "Anna").click();
  await expect(form.getByText(text("HUF 7.50 of the HUF 20.00 you entered isn't in the items yet."))).toBeVisible();
  await form.getByRole("button", { name: text("Use HUF 12.50 as the amount") }).click();
  await save(form);
  await expect(page.getByRole("main").getByRole("button", { name: /Dinner/ })).toContainText(text("HUF 12.50"));
  await openDetails(page, /Dinner/);
  await expect(dialog(page).getByText(text("HUF 12.50 at 1 HUF = 0.25 INR"))).toBeVisible();
  await expect(dialog(page).getByRole("region", { name: "Items" })).toContainText(text("HUF 12.50"));
  const [{ id }] = (await group.state()).expenses;
  const { link } = await anna.must("POST", group.path(`/expenses/${id}/link`), {});
  await page.goto(`/pick#${link.token}`);
  await expect(page.getByRole("listitem").filter({ hasText: "Lángos" })).toContainText(text("HUF 12.50"));
  await expect(page.getByText(text("HUF 12.50 in total, ₹3.13 in the group"))).toBeVisible();

  await inBaht(page, group.id, day, "1.25");
  await choice(form, "Currency").selectOption("IQD");
  await field(form, "Description").fill("Tea");
  await field(form, "Amount (IQD)").fill("1.250");
  await expect(field(form, "1 IQD in INR")).toHaveValue("0.07");
  await choice(form, "Paid by").selectOption("several");
  await field(form, "Anna paid").fill("1");
  await expect(form.getByText(text("IQD 0.250 left"))).toBeVisible();
  await field(form, "Ben paid").fill("0.250");
  await button(form, "Exact").click();
  await field(form, "Anna exact").fill("1");
  await expect(form.getByText(text("IQD 0.250 left"))).toBeVisible();
  await field(form, "Ben exact").fill("0.250");
  await save(form);
  await openDetails(page, /Tea/);
  await expectPaid(dialog(page), "Ben ₹0.02 IQD 0.250");
});

test("a rate that arrives while someone types their own doesn't get into it", async ({ page }) => {
  const day = "2026-02-19";
  await setRate("THB", "INR", day, { rate: 2.7261 });
  const { group, saved } = await trip(page);
  let answer = () => {};
  await page.route("**/rate?*", async (route) => {
    const response = await route.fetch();
    await new Promise<void>((resolve) => (answer = resolve));
    await route.fulfill({ response });
  });
  for (const [into, value, comesTo] of [
    [rate, "3", "3000.00"],
    [total, "2800", "2.8"],
  ] as const) {
    const before = answer;
    const form = await inBaht(page, group.id, day, "1000");
    await expect.poll(() => answer !== before).toBe(true);
    await into(form).click();
    answer();
    await expect(button(form, "Use 2.7261")).toBeVisible();
    await page.keyboard.type(value);
    await expect(into(form)).toHaveValue(value);
    await expect(into === rate ? total(form) : rate(form)).toHaveValue(comesTo);
    if (into === rate) {
      await button(form, "Use 2.7261").click();
      await expect(rate(form)).toHaveValue("2.7261");
      page.once("dialog", (d) => d.accept());
    } else await save(form);
  }
  expect(await saved()).toMatchObject({ amount_cents: 280_000, original: { rate: "2.8", rate_date: null } });
});

test("one that's in the wrong currency can go back to the group's, and the last one used is easy to find", async ({ page }) => {
  const { anna, group, saved, Anna, Ben } = await trip(page);
  await anna.must("POST", group.path("/expenses"), paidIn("THB", "2.5", expense({ paidBy: Anna, among: [Anna, Ben], cents: 10_000 })));
  await page.goto(`/groups/${group.id}`);
  await openDetails(page, /Dinner/);
  await button(dialog(page), "Edit").click();
  const form = dialog(page);
  expect((await choice(form, "Currency").locator("option").allTextContents()).slice(0, 2)).toEqual(["INR – Indian Rupee", "THB"]);
  await choice(form, "Currency").selectOption("INR");
  await expect(rate(form)).toHaveCount(0);
  await expect(field(form, "Amount (INR)")).toHaveValue("100.00");
  // The rate it was saved with is still there, and nothing has to be looked up for it.
  await choice(form, "Currency").selectOption("THB");
  await expect(rate(form)).toHaveValue("2.5");
  await expect(form.getByText(/Looking up/)).toHaveCount(0);
  await choice(form, "Currency").selectOption("INR");
  await save(form);
  expect(await saved()).toMatchObject({ amount_cents: 10_000 });
  expect(await saved()).not.toHaveProperty("original");
});

test("what repeats has to be in the group's currency", async ({ page }) => {
  const day = "2026-02-15";
  const { group } = await trip(page);
  const form = await inBaht(page, group.id, day);
  await openMore(form);
  await choice(form, "Repeat").selectOption("monthly");
  const why = form.getByText("An expense that repeats has to be in INR: nobody can know the exchange rates of the ones to come.");
  await expect(why).toBeVisible();
  await button(form, "Save").click();
  await expect(why).toHaveCount(2);
  expect((await group.state()).schedules).toEqual([]);
  await choice(form, "Currency").selectOption("INR");
  await expect(why).toHaveCount(1);
});

test("a rate into the group's currency isn't kept if that's changed while the form is open", async ({ page }) => {
  const day = "2026-02-17";
  await setRate("THB", "EUR", day, { rate: 0.025 });
  await setRate("THB", "INR", day, { rate: 2.7 });
  const { anna, group, saved } = await trip(page);
  const changeGroup = async (currency: string) => {
    await anna.must("PATCH", group.path("/settings"), { currency });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  };
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = dialog(page);
  await field(form, "Description").fill("Dinner");
  await field(form, "Date").fill(day);
  await field(form, "Amount (INR)").fill("1000");
  // An amount in the group's currency stays in that, as before.
  await changeGroup("EUR");
  await expect(field(form, "Amount (EUR)")).toHaveValue("1000");
  await expect(choice(form, "Currency")).toHaveValue("EUR");

  await choice(form, "Currency").selectOption("THB");
  await expect(field(form, "1 THB in EUR")).toHaveValue("0.025");
  await changeGroup("INR");
  await expect(rate(form)).toHaveValue("2.7");
  await expect(total(form)).toHaveValue("2700.00");
  await save(form);
  expect(await saved()).toMatchObject({ amount_cents: 270_000, original: { currency: "THB", rate: "2.7" } });
});

test("the group can't change its currency by then, and says why", async ({ page }) => {
  const { anna, group, Anna, Ben } = await trip(page);
  await page.goto(`/groups/${group.id}`);
  await openTab(page, "Settings");
  await expect(page.getByLabel("Currency")).toBeEnabled();
  const id: string = (await anna.must("POST", group.path("/expenses"), paidIn("THB", "2.5", expense({ paidBy: Anna, among: [Ben] })))).id;
  await page.reload();
  await openTab(page, "Settings");
  await expect(page.getByLabel("Currency")).toBeDisabled();
  await expect(page.getByText("It can't be changed, because expenses were paid in other currencies, with exchange rates into INR.")).toBeVisible();
  // The page doesn't have deleted ones, so the server says it.
  await anna.must("DELETE", group.path(`/expenses/${id}`));
  await page.reload();
  await openTab(page, "Settings");
  await page.getByLabel("Currency").selectOption("EUR");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Deleted ones count too, because they can be restored.")).toBeVisible();
});

test("a currency that's chosen in Settings, but not saved, is dropped when it can't be changed any more", async ({ page }) => {
  const { anna, group, Anna, Ben } = await trip(page);
  await page.goto(`/groups/${group.id}`);
  await openTab(page, "Settings");
  await page.getByLabel("Currency").selectOption("USD");
  await anna.must("POST", group.path("/expenses"), paidIn("THB", "2.5", expense({ paidBy: Anna, among: [Ben] })));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByLabel("Currency")).toBeDisabled();
  await expect(page.getByLabel("Currency")).toHaveValue("INR");
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await page.getByLabel("Group name").fill("Bangkok");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect((await group.state()).settings).toMatchObject({ group_name: "Bangkok", currency: "INR" });
});

test.describe("scan a receipt from abroad", () => {
  const THAI = receipt(
    [
      ["item", "Curry", "180.00"],
      ["item", "Beer", "120.00"],
    ],
    "300.00",
    { currency: "฿", merchant: "Krua Thai", date_printed: "16/02/2026", date: "2026-02-16" },
  );
  async function scanned(page: Page, answer: Parameters<typeof photoOf>[0], before?: (form: Locator) => Promise<void>) {
    const world = await trip(page);
    await page.goto(`/groups/${world.group.id}`);
    await page.getByRole("button", { name: "Add expense" }).first().click();
    const form = dialog(page);
    await before?.(form);
    await form.getByLabel("Choose photos").setInputFiles((await photoOf(answer)).file);
    await button(form, "Scan new photo 1").click();
    return { ...world, form };
  }

  test("its currency is offered, and nothing is filled in before someone agrees", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await setRate("THB", "INR", "2026-02-16", { rate: 2.75 });
    const { form, saved } = await scanned(page, THAI);
    await expect(form.getByText("This receipt is in ฿, and the amount above is in INR.")).toBeVisible();
    await expect(field(form, "Description")).toHaveValue("");
    await expect(choice(form, "Currency")).toHaveValue("INR");
    await button(form, "Change to THB").click();
    await expect(form.getByText(text("Together that's THB 300.00, as it says on the receipt."))).toBeVisible();
    await expect(field(form, "Amount (THB)")).toHaveValue("300.00");
    await expect(field(form, "Item 1 amount")).toHaveValue("180.00");
    // The rate of the day on the receipt.
    await expect(field(form, "Date")).toHaveValue("2026-02-16");
    await expect(rate(form)).toHaveValue("2.75");
    await expect(total(form)).toHaveValue("825.00");
    await button(form.getByRole("group", { name: "Who had all of it" }), "Everyone").click();
    await save(form);
    expect(await saved()).toMatchObject({ amount_cents: 82_500, original: { currency: "THB", amount: 30_000, rate: "2.75", rate_date: "2026-02-16" } });
  });

  test("a sign that several have is asked about", async ({ page }) => {
    const { form } = await scanned(page, receipt([["item", "Tea", "2.50"]], "2.50", { currency: "$" }));
    await expect(form.getByText("Which currency is it?")).toBeVisible();
    await button(form, "SGD").click();
    await expect(field(form, "Amount (SGD)")).toHaveValue("2.50");
  });

  test("with items in the group's currency there already, they can only be replaced, not mixed", async ({ page }) => {
    const { form } = await scanned(page, THAI, async (form) => {
      await openSplit(form);
      await button(form, "By item").click();
      await field(form, "Item 1 name").fill("Visa");
      await field(form, "Item 1 amount").fill("2000");
    });
    await button(form, "Change to THB").click();
    await expect(form.getByText("On the bill already: 1 item. On the receipt: 2 items in THB, instead of INR.")).toBeVisible();
    await expect(button(form, "Add to it")).toHaveCount(0);
    await expect(choice(form, "Currency")).toHaveValue("INR");
    await button(form, "Replace what's there").click();
    await expect(field(form, "Item 1 name")).toHaveValue("Curry");
    await expect(choice(form, "Currency")).toHaveValue("THB");
  });

  test("and in the currency that's chosen it's filled in straight away", async ({ page }) => {
    const { form } = await scanned(page, THAI, async (form) => {
      await choice(form, "Currency").selectOption("THB");
    });
    await expect(field(form, "Amount (THB)")).toHaveValue("300.00");
  });
});

test("someone with a link sees the prices on the bill, and what they'd owe in the group's currency", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const { anna, group, Anna, Ben, saved } = await trip(page);
  const items: Parameters<typeof itemized>[0]["items"] = [
    ["Curry", 18_000, [Anna]],
    ["Beer", 12_000, [Anna]],
  ];
  const { id } = await anna.must("POST", group.path("/expenses"), paidIn("THB", "2.7261", itemized({ paidBy: Anna, items, tip: 3000 })));
  const { link } = await anna.must("POST", group.path(`/expenses/${id}/link`), {});
  await page.goto(`/pick#${link.token}`);
  await expect(page.getByText(text("THB 330.00 in total, ₹899.61 in the group"))).toBeVisible();
  await page.getByRole("button", { name: "Ben", exact: true }).click();
  await page.getByRole("checkbox", { name: /Beer/ }).check({ force: true });
  await expect(page.getByRole("listitem").filter({ hasText: "Beer" })).toContainText(text("THB 120.00"));
  await expect(page.getByText("You'd owe ₹359.84")).toBeVisible();
  await button(page.locator("body"), "Save").click();
  await expect(page.getByText("Saved.")).toBeVisible();

  // Using them opens the form in baht, at the rate it had.
  await page.goto(`/groups/${group.id}`);
  await openDetails(page, /Dinner/);
  await dialog(page).getByRole("button", { name: /^Use / }).click();
  await expect(field(dialog(page), "Item 2 amount")).toHaveValue("120.00");
  await expect(rate(dialog(page))).toHaveValue("2.7261");
  await button(dialog(page).getByRole("group", { name: /^Who had Item 1/ }), "Anna").click();
  await save(dialog(page));
  const { splits, original } = await saved();
  expect(original).toMatchObject({ currency: "THB", rate: "2.7261" });
  expect(Object.fromEntries(splits.map((s) => [s.member_id, s.share_cents]))).toEqual({ [Anna]: 53_977, [Ben]: 35_984 });
});
