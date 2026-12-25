import { test as base, expect, type Page } from "@playwright/test";
import { BASE_URL } from "./app";
import type { User } from "./fixtures";

/** Every page starts with the install banner dismissed: Chrome decides for itself when to offer it. */
export const test = base.extend({
  context: async ({ context, serviceWorkers }, provide) => {
    // With INTERCEPT, it's on from the start. Turned on while a page is loading, Chrome can lose what's under way, and the page waits for good.
    if (serviceWorkers === "block")
      await context.route(
        () => false,
        () => {},
      );
    await context.addInitScript(() => localStorage.setItem("splitwisely-install-dismissed", "1"));
    await provide(context);
  },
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
