import { type BrowserContext, test as base, expect, type Locator, type Page } from "@playwright/test";
import { BASE_URL } from "./app";
import type { User } from "./fixtures";

/** How long a blank tab gets to answer. With tracing on, Playwright itself waits 3 seconds for it first. */
const TAB_MS = 6000;

/** Null if it takes longer than that. */
async function inTime<T>(work: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, TAB_MS, null);
  });
  return Promise.race([work.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/**
 * A new tab, or null if it doesn't work. Now and then Chrome makes one that never does anything, mostly right after it was started, and a page opened in it
 * would never load. This only looks at the tab while it's still blank, so it can't hide a page of the app that hangs.
 */
async function tryNewTab(context: BrowserContext): Promise<Page | null> {
  const page = await context.newPage();
  if (await inTime(page.evaluate(() => true))) return page;
  const test = base.info();
  test.setTimeout(test.timeout + 3 * TAB_MS);
  console.log(`[blank tab] didn't answer: ${test.titlePath.join(" › ")}`);
  await inTime(page.close());
  return null;
}

/** For tests that need another one than their `page`. */
export async function newTab(context: BrowserContext): Promise<Page> {
  const page = (await tryNewTab(context)) ?? (await tryNewTab(context));
  if (!page) throw new Error("The browser doesn't open tabs that work.");
  return page;
}

/** Every page starts with the install banner dismissed: Chrome decides for itself when to offer it. */
export const test = base.extend({
  context: async ({ context, serviceWorkers }, provide) => {
    const prepare = async (context: BrowserContext) => {
      // With INTERCEPT, it's on from the start. Turned on while a page is loading, Chrome can lose what's under way, and the page waits for good.
      if (serviceWorkers === "block")
        await context.route(
          () => false,
          () => {},
        );
      await context.addInitScript(() => localStorage.setItem("splitwisely-install-dismissed", "1"));
    };
    await prepare(context);
    // Already here, because with another browser it's another context as well.
    if (await tryNewTab(context)) return provide(context);
    // They get the options of the test and of the configuration, and the trace, like the ones from Playwright.
    const browser = await context.browser()!.browserType().launch();
    const other = await browser.newContext();
    await prepare(other);
    await newTab(other);
    await provide(other);
    await other.close();
    await browser.close();
  },
  /** The one that was looked at above. */
  page: async ({ context }, provide) => provide(context.pages().at(-1)!),
});
export { expect };

/**
 * For tests that hold back or fail a request, with `test.use(INTERCEPT)`. Once the app's service worker takes over, which
 * can happen at any moment after loading, requests go around `page.route`.
 */
export const INTERCEPT = { serviceWorkers: "block" } as const;

/** For React to have acted on an answer. */
export const twoFrames = (page: Page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/**
 * Hold back the next request like this one until the returned function is called, which waits for the page to have the answer.
 * After that they all go through. To stop intercepting something else, wait for what's under way, with `page.unrouteAll({ behavior: "wait" })`:
 * a handler that's still fetching when it's taken away fails with "Route is already handled!".
 */
export async function holdNext(page: Page, method: string, path: string) {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const matches = (r: { method(): string; url(): string }) => r.method() === method && r.url().includes(path);
  await page.route(
    (url) => url.pathname.includes(path),
    async (route) => {
      if (matches(route.request())) await held;
      await route.continue();
    },
  );
  return async () => {
    const answer = page.waitForResponse((r) => matches(r.request()));
    letGo();
    await (await answer).finished();
    await twoFrames(page);
  };
}

/** Give the browser this user's session, for tests that aren't about signing in. */
export async function signInAs(page: Page, user: User) {
  await page.context().addCookies([...user.cookies].map(([name, value]) => ({ name, value, url: BASE_URL })));
}

export async function fillSignIn(page: Page, email: string, password: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await submit(page, "Sign in").click();
}

/** The form's own button. The tabs above it have the same names. */
export const submit = (page: Page, name: string) => page.locator("form").getByRole("button", { name, exact: true });

/** The bar at the bottom of a phone, or with more room the one at the top of a group. */
const nav = (page: Page) => page.getByRole("navigation", { name: /^(Primary|Sections)$/ });
/** What's further inside of one of the places in that. */
const INSIDE: Record<string, string> = { People: "Balances", Activity: "Group", Categories: "Group", Settings: "Group" };

/** Go somewhere in the group, by the same way as someone would. */
export async function openTab(page: Page, name: string) {
  const place = nav(page).getByRole("button", { name: INSIDE[name] ?? name, exact: true });
  await place.click();
  if (!INSIDE[name] || name === "People") return;
  await expect(place).toHaveAttribute("aria-current", "page");
  // With enough room there's a list of them next to the page, otherwise they're on it.
  const list = page.getByRole("navigation", { name: "Group", exact: true });
  const main = page.getByRole("main");
  if (await list.isVisible()) await list.getByRole("button", { name }).click();
  else await main.getByRole("button", { name: name === "Activity" ? "All activity" : new RegExp(`^${name}`) }).click();
  await expectTab(page, name);
}

/** Where the page is, by what's marked in the navigation, and for what's inside of a place also by its heading. */
export async function expectTab(page: Page, name: string) {
  await expect(nav(page).locator("[aria-current=page]")).toHaveText(INSIDE[name] ?? name);
  if (INSIDE[name]) await expect(page.getByRole("main").getByRole("heading", { name, exact: true, level: 2 })).toBeVisible();
}

/** What a group says about the person looking, like "You are owed" and "€10.25", or only "You're settled up". It's above the expenses and the balances. */
export async function expectBalance(page: Page, words: "You are owed" | "You owe" | "You owe as much as you are owed" | "You're settled up", amount?: string) {
  const [first, second] = [0, 1].map((n) => page.getByRole("region", { name: "Where you stand" }).getByRole("paragraph").nth(n));
  await expect(first).toHaveText(words);
  if (amount !== undefined) await expect(second).toHaveText(amount);
  else expect(words).toBe("You're settled up");
}

/** Open a part of a page or form that's folded up, if it is. */
export async function unfold(button: Locator) {
  // It has to be there before it can say whether it's open.
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-expanded")) === "false") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}
/** In the form of an expense: who paid, and how it's split. */
export const openSplit = (form: Locator) => unfold(form.getByRole("button", { name: /^(Paid|Received) by / }));
/** In the form of an expense: repeat, notes and money back. */
export const openMore = (form: Locator) => unfold(form.getByRole("button", { name: /^More options/ }));
/** In the form of a payment: which expenses it's for. */
export const openParts = (form: Locator) => unfold(form.getByRole("button", { name: /^What it's for/ }));
/** Under Balances: what one person's balance comes from, and what can be done about them. */
export const openPerson = (page: Page, name: string) => unfold(page.locator("#people").getByRole("button", { name: new RegExp(`^${name}\\b`) }));
/** On a phone they're behind a button. */
export async function openFilters(page: Page) {
  const button = page.getByRole("button", { name: /^Filters/ });
  // It's next to this one, if it's there at all.
  await expect(page.getByLabel("Search expenses")).toBeVisible();
  if (await button.isVisible()) await unfold(button);
}

/** The details of a payment, by what the list says about it, like "Ben paid you". */
export async function openPayment(page: Page, name: string | RegExp) {
  await page.getByRole("main").getByRole("button", { name }).click();
  const details = page.getByRole("dialog", { name: "Payment details" });
  await expect(details).toBeVisible();
  return details;
}
export async function editPayment(page: Page, name: string | RegExp) {
  await (await openPayment(page, name)).getByRole("button", { name: "Edit" }).click();
  return page.getByRole("dialog", { name: "Edit payment" });
}
export async function deletePayment(page: Page, name: string | RegExp) {
  const details = await openPayment(page, name);
  await details.getByRole("button", { name: "Delete" }).click();
  await expect(details).toContainText("Delete this payment? You can restore it under Group, in Deleted items.");
  await details.getByRole("button", { name: "Delete" }).click();
  await expect(details).toBeHidden();
}

/** From the button at the top of a group. On a computer, Balances has another one that does the same. With several to choose from, `choice` is the one, like "You owe Ben". */
export async function settleUp(page: Page, choice?: string | RegExp) {
  await page.getByRole("button", { name: "Settle up", exact: true }).first().click();
  const form = page.getByRole("dialog", { name: "Settle up" });
  if (choice) await form.getByRole("button", { name: choice }).click();
  return form;
}

/** From the menu of the account. */
export async function signOut(page: Page) {
  await page.getByRole("button", { name: /^Account\b/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}

/** The link to a group in the list of them. There's another one next to it that adds an expense. */
export const groupLink = (page: Page, name: string, includeHidden = false) => page.getByRole("main").getByRole("link", { name: new RegExp(`^${name}\\b`), includeHidden });

/** The details of an expense say this about someone under who paid it, like "Ben €20.00", with nothing before or after it. */
export const expectPaid = (details: Locator, line: string) => expectPart(details, 0, line);
/** The same under what each person's share of it is. */
export const expectShare = (details: Locator, line: string) => expectPart(details, 1, line);
/** The line about someone in one of the two. */
export const partOf = (details: Locator, list: number, name: string) =>
  details
    .getByRole("region", { name: /^(Paid|Received) by$/ })
    .getByRole("list")
    .nth(list)
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`${name}\\s`) });
async function expectPart(details: Locator, list: number, line: string) {
  // The letter in their picture is part of the text as well.
  const words = line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
  await expect(partOf(details, list, line.split(" ")[0])).toHaveText(new RegExp(`^\\s*[A-Z]{1,2}${words}\\s*$`));
}
