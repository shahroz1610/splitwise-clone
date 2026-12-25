import type { Page } from "@playwright/test";
import { expect, fillSignIn, openTab, signInAs, test } from "../support/browser";
import { newGroup, newUser, PASSWORD, stack, type User } from "../support/fixtures";
import { Device } from "../support/push";
import { readSession } from "../support/session";

/** Real subscriptions need Google's push service. This one behaves the same for the page, and leads to the fake service of the tests. */
async function fakeSubscriptions(page: Page, device: Device) {
  await page.context().grantPermissions(["notifications"]);
  await page.addInitScript((json) => {
    const KEY = "test-subscription";
    const subscription = {
      endpoint: json.endpoint,
      toJSON: () => json,
      unsubscribe: async () => {
        localStorage.removeItem(KEY);
        return true;
      },
    } as unknown as PushSubscription;
    PushManager.prototype.getSubscription = async () => (localStorage.getItem(KEY) ? subscription : null);
    PushManager.prototype.subscribe = async (options) => {
      if (!options?.userVisibleOnly || typeof options.applicationServerKey !== "string") throw new Error("Not what a browser takes.");
      localStorage.setItem(KEY, "1");
      return subscription;
    };
  }, device.subscription);
}
const inBrowser = (page: Page) => page.evaluate(() => localStorage.getItem("test-subscription"));
const isOn = async (user: User, device: Device) => (await user.must("POST", "/api/push", { endpoint: device.endpoint })).on;

/** What the service worker's own scope has, and what the test keeps there. */
interface Scope {
  registration: ServiceWorkerRegistration;
  dispatchEvent(e: Event): void;
  ExtendableEvent: new (type: string) => Event;
  clients: { openWindow(url: string): Promise<null> };
  opened: string[];
  shown: { title: string; body?: string; url?: string }[];
}

async function flat() {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
  await group.join(ben, "Ben");
  return { anna, ben, group, p: group.people };
}

test("turn notifications on, get them, hide the details, and sign out", async ({ page }) => {
  const { ben, group, p } = await flat();
  const device = new Device();
  await fakeSubscriptions(page, device);
  await signInAs(page, ben);
  await page.goto(`/groups/${group.id}`);
  await openTab(page, "Settings");
  const toggle = page.getByRole("switch", { name: "Notifications on this device" });
  await expect(toggle).not.toBeChecked();
  expect(await inBrowser(page)).toBeNull();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 2000 });
  expect((await device.messages())[0].body).toBe("Anna added “Dinner” — €20.00. You owe €20.00.");

  await page.getByRole("switch", { name: "Hide details" }).click();
  await expect(page.getByRole("switch", { name: "Hide details" })).toBeChecked();
  await group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 2000 });
  expect((await device.messages(2))[1].body).toBe("Something changed in one of your groups.");
  await page.getByRole("switch", { name: "Notifications about this group" }).click();
  await expect(page.getByRole("switch", { name: "Notifications about this group" })).not.toBeChecked();
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole("switch", { name: "Hide details" })).toBeChecked();
  await expect(page.getByRole("switch", { name: "Notifications about this group" })).not.toBeChecked();

  await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
  await expect(page.getByLabel("Email")).toBeVisible();
  expect(await inBrowser(page)).toBeNull();
  await ben.signIn();
  expect(await isOn(ben, device)).toBe(false);
});

test("off again with the same switch", async ({ page }) => {
  const { ben, group } = await flat();
  const device = new Device();
  await fakeSubscriptions(page, device);
  await signInAs(page, ben);
  await page.goto(`/groups/${group.id}#settings`);
  const toggle = page.getByRole("switch", { name: "Notifications on this device" });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect([await inBrowser(page), await isOn(ben, device)]).toEqual([null, false]);
});

test("whoever signs in after someone's session ended doesn't get their notifications", async ({ page }) => {
  const { anna, ben, group } = await flat();
  const device = new Device();
  await fakeSubscriptions(page, device);
  await signInAs(page, ben);
  await page.goto(`/groups/${group.id}#settings`);
  await page.getByRole("switch", { name: "Notifications on this device" }).click();
  await expect(page.getByRole("switch", { name: "Notifications on this device" })).toBeChecked();
  await page.context().clearCookies();
  await page.goto("/");
  await fillSignIn(page, anna.email, PASSWORD);
  await expect(page.getByRole("link", { name: /Flat/ })).toBeVisible();
  await expect.poll(() => inBrowser(page)).toBeNull();
  await expect.poll(() => isOn(ben, device)).toBe(false);
  expect(await isOn(anna, device)).toBe(false);
});

test("the same account signing in again keeps them, and a server without keys doesn't take them away", async ({ page }) => {
  const { ben, group, p } = await flat();
  const device = new Device();
  await fakeSubscriptions(page, device);
  await signInAs(page, ben);
  await page.goto(`/groups/${group.id}#settings`);
  const toggle = page.getByRole("switch", { name: "Notifications on this device" });
  await toggle.click();
  await expect(toggle).toBeChecked();

  // As when a deployment is missing its keys.
  await page.evaluate(() => sessionStorage.setItem("no-keys", "1"));
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (async (input, init) => {
      if (input !== "/api/push" || !sessionStorage.getItem("no-keys")) return real(input, init);
      sessionStorage.setItem("asked", String(init?.method));
      return Response.json({ key: null, on: false, hide_details: false });
    }) as typeof window.fetch;
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("asked"))).toBe("POST");
  await page.waitForTimeout(300);
  expect([await inBrowser(page), await page.evaluate(() => sessionStorage.getItem("asked"))]).toEqual(["1", "POST"]);
  await page.evaluate(() => sessionStorage.removeItem("no-keys"));

  // The sign-in ended without this app doing it, as by a new password.
  const { access_token } = readSession(ben).data;
  const headers = { apikey: stack.anonKey, authorization: `Bearer ${access_token}` };
  expect((await fetch(`${stack.apiUrl}/auth/v1/logout?scope=global`, { method: "POST", headers })).status).toBe(204);
  await page.context().clearCookies();
  await page.goto("/");
  await fillSignIn(page, ben.email, PASSWORD);
  await page.getByRole("link", { name: /Flat/ }).click();
  await openTab(page, "Settings");
  await expect(toggle).toBeChecked();
  expect(await inBrowser(page)).toBe("1");
  await group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 2000 });
  expect(await device.messages()).toHaveLength(1);

  await page.getByRole("button", { name: "Sign out on all devices" }).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  expect(await inBrowser(page)).toBeNull();
  await ben.signIn();
  expect(await isOn(ben, device)).toBe(false);
});

test("remind someone from the balances", async ({ page }) => {
  const { anna, ben, group, p } = await flat();
  await group.addExpense({ paidBy: p.Anna, among: [p.Ben], cents: 2000 });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}#balances`);
  const remind = page.getByRole("button", { name: "Remind" });
  await remind.click();
  await expect(page.getByText("Ben hasn't turned on notifications for this group, so a reminder can't reach them here.")).toBeVisible();
  const device = new Device();
  await ben.must("PUT", "/api/push", { subscription: device.subscription, hide_details: false });
  await remind.click();
  await expect(page.getByText("Reminded Ben.")).toBeVisible();
  expect((await device.messages())[0].body).toBe("Anna reminds you: you owe them €20.00.");
  await remind.click();
  await expect(page.getByText("You already reminded Ben in the last 24 hours.")).toBeVisible();
});

test("the service worker shows a message, and a tap opens the expense, but never another site", async ({ page, context }) => {
  const { anna, group, p } = await flat();
  const id = await group.addExpense({ paidBy: p.Anna, among: [p.Ben], description: "Lamp" });
  await signInAs(page, anna);
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));

  const cdp = await context.newCDPSession(page);
  const registered = new Promise<string>((resolve) =>
    cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const mine = registrations.find((r) => r.scopeURL === new URL("/", page.url()).href);
      if (mine) resolve(mine.registrationId);
    }),
  );
  await cdp.send("ServiceWorker.enable");
  const registrationId = await registered;
  const origin = new URL(page.url()).origin;
  const deliver = (data: string) => cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data });
  // Kept here instead of shown: on some systems all browsers share one list of notifications, so tests running side by side lose theirs.
  await worker.evaluate(() => {
    const scope = globalThis as unknown as Scope;
    scope.shown = [];
    scope.registration.showNotification = async (title, options) => {
      scope.shown.push({ title, body: options?.body, url: options?.data.url });
    };
  });
  const shown = () => worker.evaluate(() => (globalThis as unknown as Scope).shown.map((n) => [n.title, n.body, n.url]));
  /** Tap the last one, and forget them all. */
  const tap = () =>
    worker.evaluate(() => {
      const scope = globalThis as unknown as Scope;
      const { url } = scope.shown.splice(0).at(-1)!;
      scope.dispatchEvent(Object.assign(new scope.ExtendableEvent("notificationclick"), { notification: { data: { url }, close() {} } }));
    });

  const url = `/groups/${group.id}?expense=${id}`;
  await deliver(JSON.stringify({ title: "Flat", body: "Ben changed “Lamp”", url, tag: "x" }));
  await expect.poll(shown).toEqual([["Flat", "Ben changed “Lamp”", url]]);
  await tap();
  await expect(page.getByRole("dialog", { name: "Expense details" })).toContainText("Lamp");
  // Closing it doesn't bring it back the next time.
  await expect(page).toHaveURL(`/groups/${group.id}`);

  for (const bad of ["https://evil.example/", "//evil.example/x", "/auth/signout", "javascript:alert(1)", `/groups/${group.id}/../../api/x`, null]) {
    await deliver(JSON.stringify({ title: "Bad", body: "x", url: bad }));
    await expect.poll(async () => (await shown()).length).toBe(1);
    await tap();
    await expect(page).toHaveURL("/");
    await page.goto("/offline");
  }

  // With something unsaved in the way it asks first.
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Half typed");
  const questions: string[] = [];
  let answer = false;
  page.on("dialog", (d) => {
    questions.push(d.message());
    return answer ? d.accept() : d.dismiss();
  });
  await deliver(JSON.stringify({ title: "Flat", body: "x", url }));
  await expect.poll(async () => (await shown()).length).toBe(1);
  await tap();
  await expect.poll(() => questions).toEqual(["Open what the notification is about? What you haven't saved here will be lost."]);
  await expect(form.getByLabel("Description")).toHaveValue("Half typed");
  expect(context.pages()).toHaveLength(1);
  answer = true;
  await deliver(JSON.stringify({ title: "Flat", body: "x", url }));
  await expect.poll(async () => (await shown()).length).toBe(1);
  await tap();
  await expect(page.getByRole("dialog", { name: "Expense details" })).toContainText("Lamp");
  // Leaving the page doesn't ask again.
  const question = "Open what the notification is about? What you haven't saved here will be lost.";
  expect(questions).toEqual([question, question]);

  // Nor does a link to the page that's already open: without a # that loads it again.
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await form.getByLabel("Description").fill("Half typed");
  await deliver(JSON.stringify({ title: "Flat", body: "2 expenses that repeat were added.", url: `/groups/${group.id}` }));
  await expect.poll(async () => (await shown()).length).toBe(1);
  await tap();
  await expect(form).toBeHidden();
  expect(questions).toEqual([question, question, question]);

  // With a # it stays, with what was typed, so that's asked about when someone really leaves.
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await form.getByLabel("Description").fill("Half typed");
  await deliver(JSON.stringify({ title: "Flat", body: "x", url: `/groups/${group.id}#balances` }));
  await expect.poll(async () => (await shown()).length).toBe(1);
  await tap();
  await expect(page).toHaveURL(`/groups/${group.id}#balances`);
  await expect(form.getByLabel("Description")).toHaveValue("Half typed");
  await page.evaluate(() => setTimeout(() => location.reload()));
  await expect.poll(() => questions).toEqual([question, question, question, question, ""]);
  await expect(form).toBeHidden();

  // A page that's hidden and couldn't be focused leaves it to a new window.
  const opened = () => worker.evaluate(() => (globalThis as unknown as Scope).opened);
  await worker.evaluate(() => {
    const scope = globalThis as unknown as Scope;
    scope.opened = [];
    scope.clients.openWindow = async (to) => {
      scope.opened.push(String(to));
      return null;
    };
  });
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByRole("button", { name: /Lamp/ })).toBeVisible();
  await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, value: true }));
  await deliver(JSON.stringify({ title: "Flat", body: "x", url }));
  await expect.poll(async () => (await shown()).length).toBe(1);
  await tap();
  await expect.poll(opened).toEqual([url]);
  await expect(page).toHaveURL(`/groups/${group.id}`);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // One that doesn't answer is taken there, without another window.
  await page.addInitScript(() => navigator.serviceWorker.addEventListener("message", (e) => e.stopImmediatePropagation()));
  await page.reload();
  await expect(page.getByRole("button", { name: /Lamp/ })).toBeVisible();
  await deliver(JSON.stringify({ title: "Flat", body: "x", url }));
  await expect.poll(async () => (await shown()).length).toBe(1);
  await tap();
  await expect(page.getByRole("dialog", { name: "Expense details" })).toContainText("Lamp");
  expect(await opened()).toEqual([url]);

  // Something has to be shown for every message, also for one that can't be read.
  await deliver("not json");
  await expect.poll(shown).toEqual([["Splitwisely", "Something changed in one of your groups.", undefined]]);
});

test.describe("on an iPhone, in a browser tab", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" });

  test("it says to install the app first", async ({ page }) => {
    const { ben, group } = await flat();
    await page.addInitScript(() => {
      delete (window as { PushManager?: unknown }).PushManager;
    });
    await signInAs(page, ben);
    await page.goto(`/groups/${group.id}#settings`);
    await expect(page.getByText(/only works in the installed app: tap Share, then Add to Home Screen/)).toBeVisible();
    await expect(page.getByRole("switch", { name: "Notifications on this device" })).toHaveCount(0);
  });
});
