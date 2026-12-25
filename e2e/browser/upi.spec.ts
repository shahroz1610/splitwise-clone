import { readFileSync } from "node:fs";
import { devices, type Page } from "@playwright/test";
import { expect, holdNext, INTERCEPT, openTab, signInAs, test } from "../support/browser";
import { type Group, newGroup, newUser, payment, type User } from "../support/fixtures";
import { readQr } from "../support/qr";

test.use(INTERCEPT);

const ID = "ben@examplebank";

/** Anna owes Ben 500 rupees for the Boat and 1,234.50 for the House. He has a UPI ID, unless it's null. */
async function trip(page: Page, { currency = "INR", upiId = ID as string | null, joined = true } = {}) {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Goa", currency, people: ["Ben", "Cleo"] });
  if (joined) await group.join(ben, "Ben");
  if (upiId) await ben.must("PUT", "/api/upi", { upi_id: upiId });
  const { Anna, Ben } = group.people;
  await group.addExpense({ paidBy: Ben, among: [Anna], cents: 50000, description: "Boat" });
  await group.addExpense({ paidBy: Ben, among: [Anna], cents: 123450, description: "House" });
  await signInAs(page, anna);
  return { anna, ben, group };
}

const form = (page: Page) => page.getByRole("dialog", { name: "Settle up" });
const amount = (page: Page) => form(page).getByLabel(/^Amount/);
const upi = (page: Page) => form(page).getByRole("region", { name: "Pay with UPI" });
const link = (page: Page) => upi(page).getByRole("link", { name: "Try a payment link" });
const code = (page: Page) => upi(page).getByRole("img", { name: "QR code for this payment" });
const recorded = (page: Page) => form(page).getByText(/ was recorded after you opened this/);
const record = (page: Page) => form(page).getByRole("button", { name: "Record payment" });

async function settle(page: Page, group: Group) {
  await page.goto(`/groups/${group.id}`);
  await openTab(page, "Balances");
  await page.getByRole("button", { name: "Settle", exact: true }).click();
  await expect(form(page)).toBeVisible();
}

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
  await expect(page.getByText("Invite link", { exact: true })).toBeVisible();
  await expect(page.getByLabel("UPI ID")).toHaveCount(0);
  await anna.must("PUT", "/api/upi", { upi_id: "anna@examplebank" });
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
  await expect(upi(page)).toContainText(`Pay Ben with UPI${ID}`);
  await expect(upi(page)).toContainText("Pay ₹1,734.50 at this ID in your UPI app, and check the name it shows.");
  await expect(upi(page)).toContainText("this app doesn't handle the money and can't see whether you paid");
  await expect(upi(page)).toContainText("This ID was added or changed in the last 7 days.");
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
  await form(page).getByRole("listitem").filter({ hasText: "Boat" }).click();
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
      await page.getByRole("button", { name: "Settle up" }).click();
      await form(page).getByLabel("Paid to").selectOption({ label: "Ben" });
      await amount(page).fill("99.90");
      await expect(code(page)).toBeVisible();
      expect(await readQr(page, await code(page).screenshot())).toBe(`upi://pay?pa=${ID}&pn=Ben&am=99.90&cu=INR`);
      // Nothing here could open it.
      await expect(link(page)).toBeHidden();
      // Ben records it as soon as he has the money.
      await ben.must("POST", group.path("/payments"), payment(group.people.Anna, group.people.Ben, 9990));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(recorded(page)).toBeVisible();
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
  await form(page).getByRole("button", { name: "Cancel" }).click();
  // Changing a payment that was made.
  await anna.must("POST", group.path("/payments"), payment(Anna, Ben, 700));
  await page.reload();
  await openTab(page, "Expenses");
  await page.getByRole("button", { name: "Edit payment" }).click();
  await expect(page.getByRole("dialog", { name: "Edit payment" })).toBeVisible();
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
  await expect(form(page).getByText("Ben hasn't added a UPI ID. Everyone can add their own under Settings.")).toBeVisible();
  await expect(upi(page)).toHaveCount(0);
  await form(page).getByRole("button", { name: "Cancel" }).click();
  await ben.must("PUT", "/api/upi", { upi_id: ID });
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
  await cleo.must("PUT", "/api/upi", { upi_id: "cleo@examplebank" });
  await settle(page, group);
  await expect(upi(page)).toContainText(ID);
  const letGo = await holdNext(page, "GET", `/members/${id}/upi`);
  await form(page).getByLabel("Paid to").selectOption(id);
  await expect(form(page).getByLabel("Paid to")).toHaveValue(id);
  await expect(form(page)).not.toContainText(ID);
  await expect(link(page)).toHaveCount(0);
  await letGo();
  await expect(upi(page)).toContainText("Pay Cleo with UPIcleo@examplebank");
});

test.describe("coming back from the UPI app", () => {
  /** Fill in a payment and tap the link. */
  async function goAndPay(page: Page) {
    await catchLinks(page);
    const world = await trip(page);
    await settle(page, world.group);
    await form(page).getByRole("listitem").filter({ hasText: "Boat" }).click();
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
    const again = await page.context().newPage();
    await again.goto(`/groups/${group.id}`);
    await expect(amount(again)).toHaveValue("200 + 50.50");
    await again.close();

    await record(page).click();
    await expect(form(page)).toBeHidden();
    await page.reload();
    await expect(page.getByText("You are owed", { exact: true })).toBeVisible();
    await expect(form(page)).toHaveCount(0);
    const { payments } = await group.state();
    expect(payments).toMatchObject([{ amount_cents: 25050, note: "By UPI", payment_date: "2026-06-03", parts: [{ amount_cents: 25050 }] }]);
    expect(payments).toHaveLength(1);
  });

  test("closing the form forgets it, and without leaving it nothing is kept", async ({ page }) => {
    const { group } = await goAndPay(page);
    const kept = () => page.evaluate(() => localStorage.getItem("splitwisely-payment"));
    expect(await kept()).toContain("By UPI");
    expect(await kept()).not.toContain("examplebank");
    await form(page).getByRole("button", { name: "Cancel" }).click();
    expect(await kept()).toBeNull();
    await settle(page, group);
    await amount(page).fill("5");
    expect(await kept()).toBeNull();
    await page.reload();
    await expect(page.getByText("You are owed", { exact: true })).toBeVisible();
    await expect(form(page)).toHaveCount(0);
  });

  test("it doesn't open for someone else, in another group, after a day, or once signed out", async ({ page }) => {
    const { anna, ben, group } = await goAndPay(page);
    const other = await newGroup(anna, { name: "Other", currency: "INR", people: ["Ben"] });
    const nothing = async (id: string, name: string) => {
      await page.goto(`/groups/${id}`);
      await expect(page.getByRole("heading", { name })).toBeVisible();
      await expect(form(page)).toHaveCount(0);
    };
    await nothing(other.id, "Other");
    await page.context().clearCookies();
    await signInAs(page, ben);
    await nothing(group.id, "Goa");
    await page.context().clearCookies();
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}`);
    await expect(form(page)).toBeVisible();

    const age = (ms: number) =>
      page.evaluate((ms) => {
        const draft = JSON.parse(localStorage.getItem("splitwisely-payment")!);
        localStorage.setItem("splitwisely-payment", JSON.stringify({ ...draft, at: Date.now() - ms }));
      }, ms);
    await age(23 * 60 * 60 * 1000);
    await page.goto(`/groups/${other.id}`);
    await page.goto(`/groups/${group.id}`);
    await expect(form(page)).toBeVisible();
    await age(25 * 60 * 60 * 1000);
    await nothing(other.id, "Other");
    await nothing(group.id, "Goa");

    await settle(page, group);
    await upi(page).getByRole("button", { name: "Copy the UPI ID" }).click();
    await page.goto("/");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByLabel("Email")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("splitwisely-payment"))).toBeNull();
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
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(recorded(page)).toHaveText("₹250.50 from you to Ben was recorded after you opened this. Only record it again if it was paid twice.");
    await expect(record(page)).toHaveCount(0);
    await page.reload();
    await expect(form(page).getByRole("button", { name: "Record another payment" })).toBeVisible();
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
    await expect(form(page).getByRole("button", { name: "Record another payment" })).toBeVisible();
    // The same after the page was dropped at that moment.
    await page.reload();
    await expect(recorded(page)).toContainText("₹250.50 from you to Ben was recorded");
    expect(await paymentsOf(anna, group)).toEqual([[25050, "By UPI"]]);
  });
});
