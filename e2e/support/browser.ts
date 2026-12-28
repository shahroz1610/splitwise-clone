import { type BrowserContext, test as base, expect, type Page } from "@playwright/test";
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

const nav = (page: Page) => page.getByRole("navigation", { name: "Primary" });
export const openTab = (page: Page, name: string) => nav(page).getByRole("button", { name }).click();
export const expectTab = (page: Page, name: string) => expect(nav(page).locator("[aria-current=page]")).toHaveText(name);

/** One of the figures at the top of a group. */
export const stat = (page: Page, label: string) => page.getByText(label, { exact: true }).locator("xpath=following-sibling::p[1]");
