import { readFileSync } from "node:fs";
import { devices, type Page } from "@playwright/test";
import { editPayment, expect, expectBalance, fillSignIn, holdNext, INTERCEPT, newTab, openParts, openTab, settleUp, signInAs, signOut, test, twoFrames } from "../support/browser";
import { expense, type Group, newGroup, newUser, PASSWORD, payment, type User } from "../support/fixtures";
import { readQr } from "../support/qr";

test.use(INTERCEPT);

const ID = "ben@examplebank";
const setId = (user: User, upi_id: string | null) => user.must("PUT", "/api/upi", { upi_id, email: user.email });

/** Anna owes Ben 500 rupees for the Boat and 1,234.50 for the House. He has a UPI ID, unless it's null. */
async function trip(page: Page, { currency = "INR", upiId = ID as string | null, joined = true } = {}) {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Goa", currency, people: ["Ben", "Cleo"] });
  if (joined) await group.join(ben, "Ben");
  if (upiId) await setId(ben, upiId);
  const { Anna, Ben } = group.people;
  const boat = await group.addExpense({ paidBy: Ben, among: [Anna], cents: 50000, description: "Boat" });
  await group.addExpense({ paidBy: Ben, among: [Anna], cents: 123450, description: "House" });
  await signInAs(page, anna);
  return { anna, ben, group, boat };
}

const form = (page: Page) => page.getByRole("dialog", { name: "Settle up" });
const amount = (page: Page) => form(page).getByLabel(/^Amount/);
const upi = (page: Page) => form(page).getByRole("region", { name: "Pay with UPI" });
const link = (page: Page) => upi(page).getByRole("link", { name: "Try a payment link" });
const code = (page: Page) => upi(page).getByRole("img", { name: "QR code for this payment" });
const recorded = (page: Page) => form(page).getByText(/ was recorded after you opened this/);
const record = (page: Page) => form(page).getByRole("button", { name: "Record payment", exact: true });

async function settle(page: Page, group: Group) {
  await page.goto(`/groups/${group.id}`);
  await openTab(page, "Balances");
  await page.getByRole("button", { name: "Settle", exact: true }).click();
  await expect(form(page)).toBeVisible();
}

/** From the button at the top, for a payment that isn't one of the debts that are listed. */
const another = (page: Page) => settleUp(page, "Another payment");
/** Tap the expense for the Boat, which ticks it or takes the tick off. */
async function tapBoat(page: Page) {
  await openParts(form(page));
  await form(page).getByRole("listitem").filter({ hasText: "Boat" }).click();
}
/** Cancel, which asks first because something was entered or they may have paid. */
async function giveUp(page: Page, question: RegExp) {
  const asked: string[] = [];
  page.once("dialog", (d) => {
    asked.push(d.message());
    return d.accept();
  });
  await form(page).getByRole("button", { name: "Cancel" }).click();
  await expect(form(page)).toBeHidden();
  expect(asked).toEqual([expect.stringMatching(question)]);
}
const LOST = /^Close this without recording\? What you entered will be lost\.$/;
const PAID = /^Close this without recording\? If you've just paid Ben, that isn't recorded yet\.$/;

/** Note where payment links lead instead of opening an app. Returns what was opened. */
async function catchLinks(page: Page) {
  await page.addInitScript(() => {
    const opened: string[] = [];
    Object.assign(window, { opened });
    document.addEventListener("click", (e) => {
      const href = (e.target as Element).closest?.("a")?.getAttribute("href");
      if (!href?.startsWith("upi:")) return;
      e.preventDefault();
      opened.push(href);
    });
  });
  return () => page.evaluate(() => (window as unknown as { opened: string[] }).opened);
}

/** As when coming back to the window. Done once the group has been loaded again. */
async function comeBack(page: Page) {
  const loaded = page.waitForResponse((r) => r.url().endsWith("/state"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await (await loaded).finished();
  await twoFrames(page);
}

/** The payments that are kept in the browser. */
const kept = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith("splitwisely-payment"))
      .map((key) => localStorage.getItem(key))
      .join(),
  );

const paymentsOf = async (user: User, group: Group) => (await group.state(user)).payments.map((p) => [p.amount_cents, p.note]);

test("setting one's own UPI ID, correcting it and removing it", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const { anna, group } = await trip(page);
  await page.goto(`/groups/${group.id}#settings`);
  const field = page.getByLabel("UPI ID");
  const save = page.getByRole("button", { name: "Save UPI ID" });
  const own = async () => (await anna.must("GET", "/api/upi")).upi_id;
  await expect(page.getByText(/Only people in your groups in Indian rupees can see it/)).toBeVisible();
  await expect(save).toBeDisabled();
  await field.fill("anna@example.com");
  await save.click();
  await expect(page.getByText(/That looks like an email address/)).toBeVisible();
  expect(await own()).toBeNull();
  await field.fill(" anna@examplebank ");
  await save.click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByText(/That looks like an email address/)).toBeHidden();
  expect(await own()).toBe("anna@examplebank");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await page.reload();
  await expect(field).toHaveValue("anna@examplebank");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("Removed", { exact: true })).toBeVisible();
  await expect(field).toHaveValue("");
  expect(await own()).toBeNull();
});

test("in a group with another currency there's nothing to set, but one that's there can be removed", async ({ page }) => {
  const { anna, group } = await trip(page, { currency: "EUR" });
  const answered = page.waitForResponse("**/api/upi");
  await page.goto(`/groups/${group.id}#settings`);
  await (await answered).finished();
  await expect(page.getByLabel("Group name")).toBeVisible();
  await expect(page.getByLabel("UPI ID")).toHaveCount(0);
  await setId(anna, "anna@examplebank");
  await page.reload();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("Removed", { exact: true })).toBeVisible();
  expect((await anna.must("GET", "/api/upi")).upi_id).toBeNull();
});

test("paying someone on a phone: the ID to copy, and the amount in the form in the link and the QR code", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const opened = await catchLinks(page);
  const { anna, group } = await trip(page);
  await settle(page, group);
  await expect(upi(page).getByRole("heading")).toHaveText("1. Pay Ben");
  await expect(upi(page).locator("code")).toHaveText(ID);
  await expect(upi(page)).toContainText("Pay ₹1,734.50 at this ID in your UPI app, and check the name it shows.");
  await expect(form(page)).toContainText("2. Record it hereSplitwisely only records it: ₹1,734.50 from you to Ben.");
  await expect(upi(page)).toContainText(
    "An account joined as Ben in the last 7 days, and this is its ID. If you didn't expect that, ask Ben about it before you pay, and not in this app.",
  );
  // Before the link itself.
  await expect(upi(page)).toContainText(/most UPI apps refuse links to a personal ID\. One may open, look ready to pay, and then decline\..*Try a payment link/);
  await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
  await expect(upi(page).getByText("Copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ID);

  const href = (am: string, note = "") => `upi://pay?pa=${ID}&pn=Ben&am=${am}&cu=INR${note}`;
  await expect(link(page)).toHaveAttribute("href", href("1734.50"));
  await expect(code(page)).toBeHidden();
  await upi(page).getByRole("button", { name: "Show QR code" }).click();
  expect(await readQr(page, await code(page).screenshot())).toBe(href("1734.50"));

  // Typed, as a sum, for one of the expenses, and with a note that tries to add something.
  await amount(page).fill("12,50 + 8 * 2");
  await expect(link(page)).toHaveAttribute("href", href("28.50"));
  for (const nothing of ["", "0", "1.234", "5 +", "abc"]) {
    await amount(page).fill(nothing);
    await expect(upi(page).getByText("Enter an amount to get a QR code for it.")).toBeVisible();
    await expect(link(page)).toHaveCount(0);
    await expect(code(page)).toHaveCount(0);
  }
  await amount(page).fill("");
  await tapBoat(page);
  await expect(link(page)).toHaveAttribute("href", href("500.00"));
  await form(page).getByLabel("Note (optional)").fill("Boat&am=1&pa=eve@bank");
  await expect(link(page)).toHaveAttribute("href", href("500.00", "&tn=Boat%20am%201%20pa%20eve%20bank"));
  expect(await readQr(page, await code(page).screenshot())).toBe(href("500.00", "&tn=Boat%20am%201%20pa%20eve%20bank"));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await link(page).click();
  expect(await opened()).toEqual([href("500.00", "&tn=Boat%20am%201%20pa%20eve%20bank")]);
  // Whatever happened there, nothing is recorded by itself.
  expect(await paymentsOf(anna, group)).toEqual([]);
  await record(page).click();
  await expect(form(page)).toBeHidden();
  expect(await paymentsOf(anna, group)).toEqual([[50000, "Boat&am=1&pa=eve@bank"]]);
});

test("a picture of the QR code, up to what UPI apps take from one, and the usual limit", async ({ page }) => {
  const { group } = await trip(page);
  await settle(page, group);
  const save = upi(page).getByRole("button", { name: "Save QR code" });
  // Chromium on a Mac would open the list of apps there.
  await page.evaluate(() => Object.assign(navigator, { canShare: undefined }));
  await amount(page).fill("2000");
  const download = page.waitForEvent("download");
  await save.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("upi-payment.png");
  expect(await readQr(page, readFileSync(await file.path()))).toBe(`upi://pay?pa=${ID}&pn=Ben&am=2000.00&cu=INR`);
  await amount(page).fill("2000.01");
  await expect(save).toHaveCount(0);
  await expect(upi(page)).toContainText("UPI apps don't take more than ₹2,000.00 from a picture of a QR code.");
  await amount(page).fill("100000");
  await expect(upi(page)).not.toContainText("Most banks");
  await amount(page).fill("100000.01");
  await expect(upi(page)).toContainText("Most banks don't allow more than ₹100,000.00 in one UPI payment.");

  // Where the phone has a list of apps to give it to, that's what opens.
  await page.evaluate(() => {
    const shared: string[] = [];
    Object.assign(window, { shared });
    Object.assign(navigator, { canShare: () => true, share: async ({ files }: { files: File[] }) => void shared.push(...files.map((f) => `${f.name} ${f.type}`)) });
  });
  await amount(page).fill("1");
  await save.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared: string[] }).shared)).toEqual(["upi-payment.png image/png"]);
});

test.describe("at a computer", () => {
  const { viewport, isMobile, hasTouch } = devices["Desktop Chrome"];
  test.use({ viewport, isMobile, hasTouch });

  for (const colorScheme of ["light", "dark"] as const)
    test(`the QR code is there to scan, dark on white, in ${colorScheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      const { ben, group } = await trip(page);
      await page.goto(`/groups/${group.id}`);
      await another(page);
      await form(page).getByLabel("Paid to").selectOption({ label: "Ben" });
      await amount(page).fill("99.90");
      await expect(code(page)).toBeVisible();
      expect(await readQr(page, await code(page).screenshot())).toBe(`upi://pay?pa=${ID}&pn=Ben&am=99.90&cu=INR`);
      // Nothing here could open it.
      await expect(link(page)).toBeHidden();
      // Ben records it as soon as he has the money.
      await ben.must("POST", group.path("/payments"), payment(group.people.Anna, group.people.Ben, 9990));
      await comeBack(page);
      await expect(recorded(page)).toBeVisible();
    });

  test("the code on the screen doesn't change either, whether it's recorded or edited by someone else", async ({ page }) => {
    const { ben, group, boat } = await trip(page);
    const { Anna, Ben } = group.people;
    await page.goto(`/groups/${group.id}`);
    await another(page);
    await form(page).getByLabel("Paid to").selectOption(Ben);
    await tapBoat(page);
    const href = `upi://pay?pa=${ID}&pn=Ben&am=500.00&cu=INR`;
    expect(await readQr(page, await code(page).screenshot())).toBe(href);
    await ben.must("PUT", group.path(`/expenses/${boat}`), expense({ paidBy: Ben, among: [Anna], cents: 90000, description: "Boat" }));
    await comeBack(page);
    await expect(changed(page)).toBeVisible();
    expect(await readQr(page, await code(page).screenshot())).toBe(href);
    await ben.must("POST", group.path("/payments"), payment(Anna, Ben, 50000, { [boat]: 50000 }));
    await comeBack(page);
    await expect(recorded(page)).toBeVisible();
    await expect(changed(page)).toHaveCount(0);
    await expect(amount(page)).toHaveValue("500.00");
    expect(await readQr(page, await code(page).screenshot())).toBe(href);
  });

  test("someone who's deleted altogether is said to be gone too", async ({ page }) => {
    const { anna, group } = await trip(page);
    const cleo = await newUser("Cleo");
    await group.join(cleo, "Cleo");
    await setId(cleo, "cleo@examplebank");
    await page.goto(`/groups/${group.id}`);
    await another(page);
    await form(page).getByLabel("Paid to").selectOption(group.people.Cleo);
    await expect(upi(page)).toContainText("cleo@examplebank");
    await anna.must("DELETE", group.path(`/members/${group.people.Cleo}`));
    await comeBack(page);
    await expect(form(page).getByRole("alert")).toContainText("Cleo is no longer in the group, so you can't pay them with UPI from here.");
    await expect(form(page)).not.toContainText("examplebank");
  });

  test("a code that was on the screen counts as used, so the ID in it is named if it changes, but the form isn't kept for that", async ({ page }) => {
    const { ben, group } = await trip(page);
    await page.goto(`/groups/${group.id}`);
    await another(page);
    await form(page).getByLabel("Paid to").selectOption(group.people.Ben);
    await amount(page).fill("5");
    await expect(code(page)).toBeVisible();
    expect(await kept(page)).toBe("");
    await setId(ben, "ben.right@examplebank");
    await comeBack(page);
    const alert = form(page).getByRole("alert");
    await expect(alert).toHaveText("Ben changed their UPI ID after you opened this. The UPI ID you had from here was ben@examplebank.");
    // In one piece.
    expect(await alert.locator("b").evaluate((b) => b.getClientRects().length)).toBe(1);
    // One that's too long for a line is broken, and stays inside.
    const long = `${"ben.the.longest.id-".repeat(4)}x@examplebank`;
    await setId(ben, long);
    await comeBack(page);
    await expect(upi(page)).toContainText(long);
    await setId(ben, null);
    await comeBack(page);
    await expect(alert).toHaveText(`Ben removed their UPI ID after you opened this. The UPI ID you had from here is ${long}. If you haven't paid yet, ask them first.`);
    expect(await alert.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await kept(page)).toBe("");
  });

  test("an ID they copied is named rather than one that was only on the screen", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    const { ben, group } = await trip(page);
    await settle(page, group);
    await expect(code(page)).toBeVisible();
    await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
    const alert = form(page).getByRole("alert");
    for (const id of ["ben.second@examplebank", "ben.third@examplebank"]) {
      await setId(ben, id);
      await comeBack(page);
      await expect(upi(page).locator("code")).toHaveText(id);
      await expect(alert).toHaveText(`Ben changed their UPI ID after you opened this. The UPI ID you had from here was ${ID}.`);
    }
    await setId(ben, null);
    await comeBack(page);
    await expect(alert).toContainText(`The UPI ID you had from here is ${ID}.`);
  });
});

test("only for whoever pays, to someone with an ID, in Indian rupees", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => r.url().endsWith("/upi") && asked.push(r.url()));
  const { group, anna } = await trip(page);
  const { Anna, Ben, Cleo } = group.people;
  await settle(page, group);
  await expect(upi(page)).toBeVisible();
  // Someone who has no account.
  await form(page).getByLabel("Paid to").selectOption(Cleo);
  await expect(upi(page)).toHaveCount(0);
  await expect(form(page).getByText("Cleo hasn't added a UPI ID.")).toBeVisible();
  // Someone else pays, or it's paid to the viewer.
  await form(page).getByLabel("Who paid").selectOption(Cleo);
  await form(page).getByLabel("Paid to").selectOption(Anna);
  await expect(form(page)).not.toContainText("UPI");
  await form(page).getByLabel("Paid to").selectOption(Ben);
  await expect(form(page)).not.toContainText("UPI");
  await giveUp(page, LOST);
  // Changing a payment that was made.
  await anna.must("POST", group.path("/payments"), payment(Anna, Ben, 700));
  await page.reload();
  await openTab(page, "Expenses");
  await expect(await editPayment(page, "You paid Ben")).toBeVisible();
  await expect(page.getByRole("dialog")).not.toContainText("UPI");
  expect(asked).toHaveLength(1);

  await anna.must("PATCH", group.path("/settings"), { currency: "EUR" });
  await settle(page, group);
  await expect(amount(page)).toHaveValue("1727.50");
  await expect(form(page)).not.toContainText("UPI");
  expect(asked).toHaveLength(1);
});

test("someone without an ID only gets a line about it, and if it can't be looked up that can be tried again", async ({ page }) => {
  const { ben, group } = await trip(page, { upiId: null });
  await settle(page, group);
  await expect(form(page).getByText("Ben hasn't added a UPI ID. Everyone can add their own in Settings, under Group.")).toBeVisible();
  await expect(upi(page)).toHaveCount(0);
  await form(page).getByRole("button", { name: "Cancel" }).click();
  await setId(ben, ID);
  await page.route("**/upi", (route) => route.abort());
  await page.getByRole("button", { name: "Settle", exact: true }).click();
  await expect(form(page).getByText("Couldn't look up their UPI ID.")).toBeVisible();
  await page.unroute("**/upi");
  await form(page).getByRole("button", { name: "Try again" }).click();
  await expect(upi(page)).toContainText(ID);
});

test("an answer about one person never shows up for another", async ({ page }) => {
  const { group } = await trip(page);
  const letGo = await holdNext(page, "GET", `/members/${group.people.Ben}/upi`);
  await settle(page, group);
  await form(page).getByLabel("Paid to").selectOption(group.people.Cleo);
  await expect(form(page).getByText("Cleo hasn't added a UPI ID.")).toBeVisible();
  await letGo();
  await expect(form(page).getByText("Cleo hasn't added a UPI ID.")).toBeVisible();
  await expect(form(page)).not.toContainText(ID);
});

test("the ID of one person is gone as soon as another is chosen", async ({ page }) => {
  const { group } = await trip(page);
  const id = group.people.Cleo;
  const cleo = await newUser("Cleo");
  await group.join(cleo, "Cleo");
  await setId(cleo, "cleo@examplebank");
  await settle(page, group);
  await expect(upi(page)).toContainText(ID);
  const letGo = await holdNext(page, "GET", `/members/${id}/upi`);
  await form(page).getByLabel("Paid to").selectOption(id);
  await expect(form(page).getByLabel("Paid to")).toHaveValue(id);
  await expect(form(page)).not.toContainText(ID);
  await expect(link(page)).toHaveCount(0);
  await letGo();
  await expect(upi(page).getByRole("heading")).toHaveText("1. Pay Cleo");
  await expect(upi(page).locator("code")).toHaveText("cleo@examplebank");
});

test("the ID is looked up again on coming back, and it says so if it was changed or removed", async ({ page }) => {
  const { ben, group } = await trip(page);
  await settle(page, group);
  await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
  await comeBack(page);
  await expect(form(page).getByRole("alert")).toHaveCount(0);
  await setId(ben, "ben.right@examplebank");
  await comeBack(page);
  await expect(upi(page).getByRole("alert")).toHaveText("Ben changed their UPI ID after you opened this. The UPI ID you had from here was ben@examplebank.");
  await expect(link(page)).toHaveAttribute("href", /pa=ben\.right@examplebank&/);
  await expect(upi(page).getByText("Copied")).toHaveCount(0);
  // This one they haven't used, so it isn't shown any more.
  await setId(ben, null);
  await comeBack(page);
  await expect(form(page).getByRole("alert")).toHaveText(
    "Ben removed their UPI ID after you opened this. The UPI ID you had from here is ben@examplebank. If you haven't paid yet, ask them first.",
  );
  await expect(upi(page)).toHaveCount(0);
  await expect(link(page)).toHaveCount(0);
});

test("someone who's removed from the group meanwhile is said to be gone, not their ID", async ({ page }) => {
  const { anna, ben, group } = await trip(page);
  const { Anna, Ben } = group.people;
  const back = (archived: boolean) => anna.must("PATCH", group.path(`/members/${Ben}`), { archived });
  await settle(page, group);
  await expect(upi(page)).toContainText(ID);
  await ben.must("POST", group.path("/payments"), payment(Anna, Ben, 173450));
  await back(true);
  await comeBack(page);
  await expect(form(page).getByRole("alert")).toHaveText("Ben is no longer in the group, so you can't pay them with UPI from here. If you haven't paid yet, ask them first.");
  await expect(form(page)).not.toContainText(ID);
  // With the one they copied, since that may be where they've just sent the money.
  await back(false);
  await comeBack(page);
  await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
  await back(true);
  await comeBack(page);
  await expect(form(page).getByRole("alert")).toHaveText(
    `Ben is no longer in the group, so you can't pay them with UPI from here. The UPI ID you had from here is ${ID}. If you haven't paid yet, ask them first.`,
  );
  await expect(link(page)).toHaveCount(0);
});

test("a page that still shows another account can't change the ID of who's signed in", async ({ page }) => {
  const { anna, ben, group } = await trip(page);
  await setId(anna, "anna@examplebank");
  const field = page.getByLabel("UPI ID");
  const benHas = async () => (await ben.must("GET", "/api/upi")).upi_id;
  for (const act of [
    // Before this page knows.
    async () => {
      await field.fill("anna.new@examplebank");
      await page.getByRole("button", { name: "Save UPI ID" }).click();
    },
    () => page.getByRole("button", { name: "Remove", exact: true }).click(),
    // And once it does.
    async () => {
      await field.fill("anna.new@examplebank");
      await comeBack(page);
    },
  ]) {
    await signInAs(page, anna);
    await page.goto("about:blank");
    await page.goto(`/groups/${group.id}#settings`);
    await expect(field).toHaveValue("anna@examplebank");
    // In another tab.
    await signInAs(page, ben);
    await act();
    await expect(field).toHaveValue(ID);
    expect(await benHas()).toBe(ID);
  }
  // Nor while his is still being looked up: what Anna typed is gone at once.
  await signInAs(page, anna);
  await page.goto("about:blank");
  await page.goto(`/groups/${group.id}#settings`);
  await expect(field).toHaveValue("anna@examplebank");
  await field.fill("anna.new@examplebank");
  await signInAs(page, ben);
  const letGo = await holdNext(page, "GET", "/api/upi");
  await comeBack(page);
  await expect(field).toHaveValue("");
  await expect(page.getByRole("button", { name: "Save UPI ID" })).toBeDisabled();
  await letGo();
  await expect(field).toHaveValue(ID);

  await field.fill("ben.new@examplebank");
  await page.getByRole("button", { name: "Save UPI ID" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(await benHas()).toBe("ben.new@examplebank");
  expect((await anna.must("GET", "/api/upi")).upi_id).toBe("anna@examplebank");
});

/** What the form says if someone else changed what's owed. */
const changed = (page: Page) => form(page).getByRole("status").filter({ hasText: "after you opened this. The amount is still" });

test.describe("the amount stays what it was, though nobody typed it, when what's owed changes meanwhile:", () => {
  test("the other person records it for the same expense", async ({ page }) => {
    const { ben, group, boat } = await trip(page);
    await settle(page, group);
    await tapBoat(page);
    await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
    await ben.must("POST", group.path("/payments"), payment(group.people.Anna, group.people.Ben, 50000, { [boat]: 50000 }));
    await comeBack(page);
    for (const again of [false, true]) {
      if (again) await page.reload();
      // Wherever they had scrolled to.
      await expect(recorded(page)).toBeInViewport({ ratio: 1 });
      await expect(recorded(page)).toHaveText("₹500.00 from you to Ben was recorded after you opened this. Only record it again if it was paid twice.");
      await expect(amount(page)).toHaveValue("500.00");
      await expect(link(page)).toHaveAttribute("href", /am=500\.00&/);
      await expect(record(page)).toHaveCount(0);
      expect(await kept(page)).toContain('"basis":50000');
    }
  });

  test("the expense is edited", async ({ page }) => {
    const { ben, group, boat } = await trip(page);
    const { Anna, Ben } = group.people;
    await settle(page, group);
    await tapBoat(page);
    await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
    await ben.must("PUT", group.path(`/expenses/${boat}`), expense({ paidBy: Ben, among: [Anna], cents: 90000, description: "Boat" }));
    await comeBack(page);
    for (const again of [false, true]) {
      if (again) await page.reload();
      await expect(changed(page)).toContainText("What's open on what you ticked changed from ₹500.00 to ₹900.00 after you opened this. The amount is still ₹500.00.");
      await expect(amount(page)).toHaveValue("500.00");
      await expect(link(page)).toHaveAttribute("href", /am=500\.00&/);
    }
    // It only follows if they want that.
    await changed(page).getByRole("button", { name: "Use ₹900.00" }).click();
    await expect(amount(page)).toHaveValue("900.00");
    await expect(changed(page)).toHaveCount(0);
    // Or if they change something themselves.
    await amount(page).fill("");
    await tapBoat(page);
    await tapBoat(page);
    await expect(amount(page)).toHaveValue("900.00");
  });

  test("another payment is recorded, with nothing ticked", async ({ page }) => {
    const { ben, group } = await trip(page);
    await settle(page, group);
    await ben.must("POST", group.path("/payments"), payment(group.people.Anna, group.people.Ben, 50000));
    await comeBack(page);
    await expect(changed(page)).toContainText("What you owe Ben changed from ₹1,734.50 to ₹1,234.50 after you opened this. The amount is still ₹1,734.50.");
    await expect(amount(page)).toHaveValue("1734.50");
  });
});

test.describe("coming back from the UPI app", () => {
  /** Fill in a payment and tap the link. */
  async function goAndPay(page: Page) {
    await catchLinks(page);
    const world = await trip(page);
    await settle(page, world.group);
    await tapBoat(page);
    await amount(page).fill("200 + 50.50");
    await form(page).getByLabel("Date").fill("2026-06-03");
    await link(page).click();
    // Typed after that, it's still not lost.
    await form(page).getByLabel("Note (optional)").fill("By UPI");
    return world;
  }

  test("everything is still there after the phone dropped the page, and it's recorded once", async ({ page }) => {
    const { anna, group } = await goAndPay(page);
    await page.reload();
    await expect(amount(page)).toHaveValue("200 + 50.50");
    await expect(form(page).getByLabel("Paid to")).toHaveValue(group.people.Ben);
    await expect(form(page).getByRole("checkbox", { name: /Boat/ })).toBeChecked();
    await expect(form(page).getByLabel("Date")).toHaveValue("2026-06-03");
    await expect(form(page).getByLabel("Note (optional)")).toHaveValue("By UPI");
    await expect(upi(page)).toContainText(ID);
    expect(await paymentsOf(anna, group)).toEqual([]);
    // In a new window as well, which is what an installed app may get.
    const again = await newTab(page.context());
    await again.goto(`/groups/${group.id}`);
    await expect(amount(again)).toHaveValue("200 + 50.50");
    await again.close();

    await record(page).click();
    await expect(form(page)).toBeHidden();
    await page.reload();
    await expectBalance(page, "You owe", "₹1,484.00");
    await expect(form(page)).toHaveCount(0);
    const { payments } = await group.state();
    expect(payments).toMatchObject([{ amount_cents: 25050, note: "By UPI", payment_date: "2026-06-03", parts: [{ amount_cents: 25050 }] }]);
    expect(payments).toHaveLength(1);
  });

  test("closing the form after leaving to pay asks, though nothing was typed, and says why", async ({ page }) => {
    const { group } = await trip(page);
    await settle(page, group);
    await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
    await expect.poll(() => kept(page)).toContain(group.id);
    const asked = page.waitForEvent("dialog").then(async (d) => {
      await d.dismiss();
      return d.message();
    });
    await page.keyboard.press("Escape");
    expect(await asked).toMatch(PAID);
    await expect(amount(page)).toHaveValue("1734.50");
    expect(await kept(page)).toContain(group.id);
    await giveUp(page, PAID);
    expect(await kept(page)).toBe("");
  });

  test("closing the form forgets it, and without leaving it nothing is kept", async ({ page }) => {
    const { group } = await goAndPay(page);
    expect(await kept(page)).toContain("By UPI");
    expect(await kept(page)).not.toContain("examplebank");
    await giveUp(page, LOST);
    expect(await kept(page)).toBe("");
    await settle(page, group);
    await amount(page).fill("5");
    expect(await kept(page)).toBe("");
    await page.reload();
    await expectBalance(page, "You owe", "₹1,734.50");
    await expect(form(page)).toHaveCount(0);
  });

  test("it doesn't open in another group, after a day, once signed out, or for someone else, who doesn't find it in the browser either", async ({ page }) => {
    const { anna, ben, group } = await goAndPay(page);
    const other = await newGroup(anna, { name: "Other", currency: "INR", people: ["Ben"] });
    const nothing = async (id: string, name: string) => {
      await page.goto(`/groups/${id}`);
      await expect(page.getByRole("heading", { name })).toBeVisible();
      await expect(form(page)).toHaveCount(0);
    };
    const age = (hours: number) =>
      page.evaluate((ms) => {
        for (const key of Object.keys(localStorage).filter((k) => k.startsWith("splitwisely-payment")))
          localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), at: Date.now() - ms }));
      }, hours * 3_600_000);
    await nothing(other.id, "Other");
    await age(23);
    await page.goto(`/groups/${group.id}`);
    await expect(form(page)).toBeVisible();
    await age(25);
    await nothing(other.id, "Other");
    await nothing(group.id, "Goa");

    const pay = async () => {
      await settle(page, group);
      await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
      expect(await kept(page)).toContain(group.id);
      // An entry that can't be read doesn't keep the others from being deleted.
      await page.evaluate(() => localStorage.setItem("splitwisely-payment-0", "{"));
    };
    await pay();
    await page.goto("/");
    await signInAs(page, ben);
    await nothing(group.id, "Goa");
    expect(await kept(page)).toBe("");
    await signInAs(page, anna);
    await pay();
    await page.goto("/");
    await signOut(page);
    await expect(page.getByLabel("Email")).toBeVisible();
    expect(await kept(page)).toBe("");
  });

  test("it's still there after signing in again, if the sign-in ended meanwhile, and doesn't say whose it is", async ({ page }) => {
    const { anna, group } = await goAndPay(page);
    await page.context().clearCookies();
    await comeBack(page);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(form(page)).toHaveCount(0);
    expect(await kept(page)).toContain("By UPI");
    for (const secret of [anna.email, anna.email.split("@")[0], "examplebank"]) expect(await kept(page)).not.toContain(secret);
    await fillSignIn(page, anna.email, PASSWORD);
    await expect(amount(page)).toHaveValue("200 + 50.50");
    await expect(form(page).getByLabel("Note (optional)")).toHaveValue("By UPI");
    // Not for ever, even if nobody signs in here again.
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage).filter((k) => k.startsWith("splitwisely-payment")))
        localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), at: Date.now() - 25 * 3_600_000 }));
    });
    await page.context().clearCookies();
    await page.goto(`/groups/${group.id}`);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect.poll(() => kept(page)).toBe("");
  });

  test("signing out in another tab stops it from being kept here again", async ({ page }) => {
    // It loads again when it hears about that. A browser without this, or one that has put the page to sleep, doesn't tell it.
    await page.addInitScript(() => Reflect.deleteProperty(window, "BroadcastChannel"));
    await goAndPay(page);
    const tab = await newTab(page.context());
    await tab.goto("/");
    await signOut(tab);
    await expect(tab.getByLabel("Email")).toBeVisible();
    // This page doesn't know yet.
    await expect(form(page)).toBeVisible();
    await form(page).getByLabel("Note (optional)").fill("Between you and me");
    await twoFrames(page);
    expect(await kept(page)).toBe("");
  });

  test("nothing of it is left for whoever signs in next in another tab, though the form was still open here", async ({ page }) => {
    const { ben, group } = await goAndPay(page);
    await form(page).getByLabel("Note (optional)").fill("Between you and me");
    const tab = await newTab(page.context());
    await tab.goto("/");
    await signOut(tab);
    await expect(tab.getByLabel("Email")).toBeVisible();
    expect(await kept(tab)).toBe("");
    await signInAs(tab, ben);
    await comeBack(page);
    await expect(form(page)).toHaveCount(0);
    expect(await kept(page)).toBe("");
    await tab.goto(`/groups/${group.id}`);
    await expect(tab.getByRole("heading", { name: "Goa" })).toBeVisible();
    await expect(form(tab)).toHaveCount(0);
  });

  test("closing a form leaves the one in another tab, and a payment to that person forgets it", async ({ page }) => {
    const { anna, ben, group, boat } = await goAndPay(page);
    const other = await newGroup(anna, { name: "Other", currency: "INR", people: ["Ben"] });
    await other.join(ben, "Ben");
    const tab = await newTab(page.context());
    await tab.goto(`/groups/${other.id}`);
    await other.addExpense({ paidBy: other.people.Ben, among: [other.people.Anna], cents: 7700 });
    await settle(tab, other);
    await upi(tab).getByRole("button", { name: "Copy the UPI ID" }).click();
    await giveUp(page, LOST);
    await tab.reload();
    await expect(amount(tab)).toHaveValue("77.00");
    // An expense that's opened from a notification comes first. It's still kept, but not shown.
    await tab.goto("about:blank");
    await settle(page, group);
    await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
    await page.goto(`/groups/${group.id}?expense=${boat}`);
    await page.getByRole("button", { name: "Settle this" }).click();
    expect(await kept(page)).toContain(group.id);
    await record(page).click();
    await expect(form(page)).toHaveCount(0);
    expect(await kept(page)).not.toContain(group.id);
    expect(await kept(page)).toContain(other.id);
  });

  test("if the other person recorded it meanwhile, it says so before it's recorded again", async ({ page }) => {
    const { ben, group } = await goAndPay(page);
    const { Anna, Ben } = group.people;
    // Another amount.
    await ben.must("POST", group.path("/payments"), payment(Anna, Ben, 25000));
    await page.reload();
    await expect(amount(page)).toHaveValue("200 + 50.50");
    await expect(record(page)).toBeVisible();
    await ben.must("POST", group.path("/payments"), payment(Anna, Ben, 25050));
    await comeBack(page);
    await expect(recorded(page)).toHaveText("₹250.50 from you to Ben was recorded after you opened this. Only record it again if it was paid twice.");
    await expect(record(page)).toHaveCount(0);
    await page.reload();
    await expect(form(page).getByRole("button", { name: "Record payment again" })).toBeVisible();
    await amount(page).fill("250");
    await expect(recorded(page)).toBeVisible();
    await amount(page).fill("251");
    await expect(record(page)).toBeVisible();
  });

  test("if the answer to recording it got lost, it says that it's recorded", async ({ page }) => {
    const { anna, group } = await goAndPay(page);
    await page.route("**/payments", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await record(page).click();
    await expect(recorded(page)).toContainText("₹250.50 from you to Ben was recorded");
    await expect(form(page).getByRole("button", { name: "Record payment again" })).toBeVisible();
    // The same after the page was dropped at that moment.
    await page.reload();
    await expect(recorded(page)).toContainText("₹250.50 from you to Ben was recorded");
    expect(await paymentsOf(anna, group)).toEqual([[25050, "By UPI"]]);
  });
});
