import type { Page, WebSocketRoute } from "@playwright/test";
import { expect, expectBalance, groupLink, INTERCEPT, newTab, openTab, signInAs, signOut, submit, test, twoFrames } from "../support/browser";
import { expense, type Group, newGroup, newUser, payment } from "../support/fixtures";

// Nothing in here comes back to a page, or touches it, before what someone else changed is on it.

const isState = (r: { url(): string }) => r.url().endsWith("/state");
const SOCKET = /\/realtime\/v1\/websocket/;

/** A group that two people with an account are in. */
async function flat() {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  await group.join(ben, "Ben");
  return { anna, ben, group, ...(group.people as { Anna: string; Ben: string; Cleo: string }) };
}

/** Until the page listens, by what Realtime answers. */
async function joined(page: Page, open: () => Promise<unknown>) {
  const [socket] = await Promise.all([
    page
      .waitForEvent("websocket", (ws) => SOCKET.test(ws.url()))
      .then(async (ws) => {
        await ws.waitForEvent("framereceived", ({ payload }) => String(payload).includes("phx_reply") && String(payload).includes("postgres_changes"));
        return ws;
      }),
    open(),
  ]);
  return socket;
}

/** Open a group and wait until it's loaded for the last time by itself, so that from then on only something it hears can change it. */
async function openSettled(page: Page, group: Group, tab = "") {
  const socket = await joined(page, () => page.goto(`/groups/${group.id}${tab}`));
  await (await page.waitForResponse(isState)).finished();
  return socket;
}

test("what one person adds is on the other one's phone: an expense, a comment and a payment", async ({ page, browser }) => {
  const { anna, ben, group } = await flat();
  const context = await browser.newContext();
  const hers = await newTab(context);
  await signInAs(hers, anna);
  await signInAs(page, ben);
  await openSettled(page, group);
  await hers.goto(`/groups/${group.id}`);

  await hers.getByRole("button", { name: "Add expense" }).first().click();
  const form = hers.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Lamp");
  await form.getByLabel("Amount (EUR)").fill("30");
  await form.getByRole("button", { name: "Save" }).click();
  const lamp = (of: Page) => of.getByRole("main").getByRole("button", { name: /Lamp/ });
  await expect(lamp(page)).toContainText("€30.00");
  await expectBalance(page, "You owe", "€10.00");

  await lamp(page).click();
  const comments = (of: Page) => of.getByRole("dialog", { name: "Expense details" }).getByRole("region", { name: "Comments" });
  await expect(comments(page)).toBeVisible();
  await lamp(hers).click();
  await comments(hers).getByLabel("Add a comment").fill("For the hall");
  await comments(hers).getByRole("button", { name: "Send" }).click();
  await expect(comments(page).getByRole("listitem")).toContainText("For the hall");
  // Without an entry in the activity.
  await comments(hers).getByRole("button", { name: "Delete your comment" }).click();
  await comments(hers).getByRole("button", { name: "Delete comment" }).click();
  await expect(comments(page).getByRole("listitem")).toHaveCount(0);

  await page.getByRole("dialog", { name: "Expense details" }).getByRole("button", { name: "Close" }).click();
  await anna.must("POST", group.path("/payments"), payment(group.people.Ben, group.people.Anna, 1000));
  await expect(page.getByRole("main").getByRole("button", { name: /You paid Anna/ })).toBeVisible();
  await expectBalance(page, "You're settled up");
  await context.close();
});

test("a form that's being filled in keeps what was typed, and the cursor", async ({ page }) => {
  const { anna, ben, group, Anna, Ben } = await flat();
  await signInAs(page, ben);
  await openSettled(page, group);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Amount (EUR)").fill("12");
  const description = form.getByLabel("Description");
  await description.fill("Half a");
  await anna.must("POST", group.path("/expenses"), expense({ paidBy: Anna, among: [Ben], description: "Lamp" }));
  await expect(page.getByRole("main").getByText("Lamp")).toBeAttached();
  await expect(description).toBeFocused();
  await page.keyboard.type(" sofa");
  await expect(description).toHaveValue("Half a sofa");
  await expect(form.getByLabel("Amount (EUR)")).toHaveValue("12");
});

test("the list of deleted items, which is loaded by itself, follows as well", async ({ page }) => {
  const { anna, ben, group, Anna, Ben } = await flat();
  const add = (description: string) => group.addExpense({ paidBy: Anna, among: [Ben], description });
  const [lamp, chair] = [await add("Lamp"), await add("Chair")];
  await anna.must("DELETE", group.path(`/expenses/${lamp}`));
  await signInAs(page, ben);
  await openSettled(page, group);
  await openTab(page, "Activity");
  await page.getByRole("button", { name: "Deleted items" }).click();
  const main = page.getByRole("main");
  await expect(main.getByText(/^Deleted “Lamp”/)).toBeVisible();
  await anna.must("DELETE", group.path(`/expenses/${chair}`));
  await expect(main.getByText(/^Deleted “Chair”/)).toBeVisible();
  await expect(main.getByRole("button", { name: "Restore" })).toHaveCount(2);
  const entry = (await group.state()).activity.find((a) => a.message.includes("Lamp") && a.kind === "expense_deleted")!;
  await anna.must("POST", group.path(`/activity/${entry.id}/restore`));
  await expect(main.getByText(/^Deleted “Lamp”/)).toHaveCount(0);
  await expect(main.getByText(/^Deleted “Chair”/)).toBeVisible();
});

test("so does the invite link, which someone may have replaced", async ({ page }) => {
  const { anna, ben, group } = await flat();
  await signInAs(page, ben);
  await openSettled(page, group);
  await openTab(page, "Group");
  const link = page.getByRole("main").getByRole("textbox", { name: /invite/i });
  await expect(link).toHaveValue(new RegExp(`/join/${await group.inviteCode()}$`));
  await anna.must("POST", group.path("/invite"), {});
  await expect(link).toHaveValue(new RegExp(`/join/${await group.inviteCode()}$`));
});

test.describe("on a computer", () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  test("the list of groups next to it says the same about this one as the page", async ({ page }) => {
    const { anna, ben, group, Anna, Ben } = await flat();
    await signInAs(page, ben);
    await openSettled(page, group);
    await anna.must("POST", group.path("/expenses"), expense({ paidBy: Anna, among: [Ben], cents: 1234 }));
    await expectBalance(page, "You owe", "€12.34");
    await expect(page.getByRole("navigation", { name: "Groups" }).getByRole("link", { name: /^Flat/ })).toContainText("€12.34");
  });
});

test("what was missed while the connection was gone is there once it's back", async ({ page }) => {
  const { anna, ben, group, Anna, Ben } = await flat();
  let open: WebSocketRoute | undefined;
  let isBlocked = false;
  let joinedAt = 0;
  let refused = () => {};
  const tried = new Promise<void>((resolve) => (refused = resolve));
  await page.routeWebSocket(SOCKET, (ws) => {
    if (isBlocked) {
      refused();
      return void ws.close();
    }
    open = ws;
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (String(message).includes("phx_reply") && String(message).includes("postgres_changes")) joinedAt = Date.now();
      ws.send(message);
    });
  });
  await page.clock.install();
  await signInAs(page, ben);
  await page.goto(`/groups/${group.id}`);
  await expect.poll(() => open !== undefined).toBe(true);
  await (await page.waitForResponse(isState)).finished();
  // What's shown is from a while ago.
  await page.clock.fastForward(10_000);

  isBlocked = true;
  await open!.close();
  await tried;
  await anna.must("POST", group.path("/expenses"), expense({ paidBy: Anna, among: [Ben], description: "Lamp" }));
  joinedAt = 0;
  isBlocked = false;
  await page.waitForRequest(isState);
  // At once, and not only with the load that comes five seconds after.
  expect(joinedAt).toBeGreaterThan(0);
  expect(Date.now() - joinedAt).toBeLessThan(4000);
  await expect(page.getByRole("main").getByRole("button", { name: /Lamp/ })).toBeVisible();
});

test.describe("when an answer never comes", () => {
  test.use(INTERCEPT);

  test("the page goes on following what happens, once it was loaded some other way", async ({ page }) => {
    const { ben, group } = await flat();
    const add = (description: string) => group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description });
    await signInAs(page, ben);
    await openSettled(page, group);
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    let count = 0;
    await page.route(
      (url) => url.pathname.endsWith("/state"),
      async (route) => {
        if (count++ === 0) await held;
        await route.continue();
      },
    );
    await Promise.all([page.waitForRequest(isState), add("Lamp")]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const main = page.getByRole("main");
    await expect(main.getByRole("button", { name: /Lamp/ })).toBeVisible();
    await add("Chair");
    await expect(main.getByRole("button", { name: /Chair/ })).toBeVisible();
    letGo();
    await page.unrouteAll({ behavior: "wait" });
  });
});

test("without Realtime everything else works, nothing is said about it, and it isn't tried for ever", async ({ page }) => {
  const { anna, ben, group, Anna, Ben } = await flat();
  let [asked, tries] = [0, 0];
  page.on("request", (r) => r.url().endsWith("/api/live") && asked++);
  await page.routeWebSocket(SOCKET, (ws) => {
    tries++;
    void ws.close();
  });
  const said: string[] = [];
  page.on("console", (message) => ["error", "warning"].includes(message.type()) && said.push(message.text()));
  page.on("pageerror", (error) => said.push(error.message));
  await page.clock.install();
  await signInAs(page, ben);
  await page.goto(`/groups/${group.id}`);
  await expectBalance(page, "You're settled up");
  await expect.poll(() => tries).toBe(1);
  // Five minutes, in steps so short that what's under way in one of them doesn't run out of time.
  for (let i = 0; i < 100; i++) {
    await page.clock.runFor(3000);
    await expect.poll(() => tries).toBe(asked);
  }
  expect(tries).toBe(6);

  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Chair");
  await form.getByLabel("Amount (EUR)").fill("30");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("main").getByRole("button", { name: /Chair/ })).toBeVisible();
  await anna.must("POST", group.path("/expenses"), expense({ paidBy: Anna, among: [Ben], description: "Lamp" }));
  // Coming back to the page loads it, as ever, and tries once more.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("main").getByRole("button", { name: /Lamp/ })).toBeVisible();
  await expect.poll(() => tries).toBeGreaterThan(6);
  await expect(page.getByRole("alert").filter({ hasText: /\w/ })).toHaveCount(0);
  expect(said).toEqual([]);
});

/** Pretend that the page is hidden, or looked at again. */
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: hidden ? "hidden" : "visible" });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    if (!hidden) window.dispatchEvent(new Event("focus"));
  }, hidden);

test("a page that's hidden for more than a minute stops listening, and catches up when it's looked at again", async ({ page }) => {
  const { anna, ben, group, Anna, Ben } = await flat();
  await page.clock.install();
  await signInAs(page, ben);
  const socket = await openSettled(page, group);
  await setHidden(page, true);
  const closed = socket.waitForEvent("close");
  await page.clock.fastForward(61_000);
  await closed;
  await anna.must("POST", group.path("/expenses"), expense({ paidBy: Anna, among: [Ben], description: "Lamp" }));
  let [asked, answered] = [0, 0];
  page.on("request", (r) => isState(r) && asked++);
  page.on("requestfinished", (r) => isState(r) && answered++);
  await joined(page, () => setHidden(page, false));
  await expect(page.getByRole("main").getByRole("button", { name: /Lamp/ })).toBeVisible();
  // Once for coming back, and once when it's sure to hear everything. Not for the connection as well, which was there a moment after the first.
  for (let i = 0; i < 15; i++) {
    await page.clock.runFor(1000);
    await expect.poll(() => answered).toBe(asked);
  }
  expect(asked).toBe(2);
});

test.describe("when the connection is dead without anyone saying so", () => {
  test.use(INTERCEPT);

  for (const when of ["while it waits for an answer", "as it gives up", "after it tried again"] as const) {
    test(`leaving the group ${when} is the end of it, also when the page is shown again`, async ({ page }) => {
      const { ben, group } = await flat();
      let isDead = false;
      let [sockets, beats, closed, asked] = [0, 0, 0, 0];
      await page.routeWebSocket(SOCKET, (ws) => {
        sockets++;
        const server = ws.connectToServer();
        ws.onMessage((message) => {
          if (isDead && String(message).includes("heartbeat")) beats++;
          server.send(message);
        });
        server.onMessage((message) => {
          if (!isDead) ws.send(message);
        });
        // The page is told nothing about that either, so for a moment it's still closing.
        ws.onClose(() => {
          closed++;
        });
      });
      await page.clock.install();
      await signInAs(page, ben);
      await page.goto(`/groups/${group.id}`);
      await expect.poll(() => sockets).toBe(1);
      await (await page.waitForResponse(isState)).finished();
      isDead = true;
      await page.route("**/api/live", (route) => {
        asked++;
        return route.abort();
      });
      const isTime = () => ({ "while it waits for an answer": beats, "as it gives up": closed, "after it tried again": asked })[when] > 0;
      // It asks every 25 seconds whether anyone is there, and waits as long for the answer.
      for (let i = 0; i < 300 && !isTime(); i++) {
        await page.clock.runFor(200);
        await twoFrames(page);
      }
      expect(isTime()).toBe(true);
      await page.getByRole("link", { name: "Back to your groups" }).click();
      await expect(groupLink(page, "Flat")).toBeVisible();
      // Until it has given up, but not so long that the library closes what it has no use for by itself, which it does after 50 seconds.
      await page.clock.runFor(when === "while it waits for an answer" ? 28_000 : 3000);
      await setHidden(page, true);
      await setHidden(page, false);
      await page.clock.runFor(5000);
      await twoFrames(page);
      expect(sockets).toBe(1);
    });
  }
});

test("it stops with the page of the group, and when signing out", async ({ page }) => {
  // Signing out leaves the page as a whole, which may be kept for the Back button. After that it can't be asked any more.
  await page.addInitScript(() => {
    const { close } = WebSocket.prototype;
    WebSocket.prototype.close = function (...args) {
      sessionStorage.setItem("closed", String(Number(sessionStorage.getItem("closed")) + 1));
      return close.apply(this, args);
    };
  });
  const timesClosed = () => page.evaluate(() => Number(sessionStorage.getItem("closed")));
  const { ben, group } = await flat();
  await signInAs(page, ben);
  const socket = await openSettled(page, group);
  const closed = socket.waitForEvent("close");
  await page.getByRole("link", { name: "Back to your groups" }).click();
  await closed;
  const before = await timesClosed();
  expect(before).toBeGreaterThan(0);
  await joined(page, () => groupLink(page, "Flat").click());
  expect(await timesClosed()).toBe(before);
  await signOut(page);
  await expect(submit(page, "Sign in")).toBeVisible();
  expect(await timesClosed()).toBeGreaterThan(before);
});

test.describe("when someone else signs in in another tab", () => {
  test.use(INTERCEPT);

  test("the page shows nothing any more, and never listens with their token", async ({ page }) => {
    const { ben, group } = await flat();
    const mallory = await newUser("Mallory");
    const sent: string[] = [];
    let open: WebSocketRoute | undefined;
    await page.routeWebSocket(SOCKET, (ws) => {
      open = ws;
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        sent.push(String(message));
        server.send(message);
      });
    });
    await signInAs(page, ben);
    await page.goto(`/groups/${group.id}`);
    await expect.poll(() => sent.some((m) => m.includes("phx_join"))).toBe(true);
    await (await page.waitForResponse(isState)).finished();

    await page.context().clearCookies();
    await signInAs(page, mallory);
    const asked = page.waitForResponse((r) => r.url().endsWith("/api/live"));
    const { token: hers } = await mallory.must("GET", "/api/live");
    sent.length = 0;
    await open!.close();
    expect((await (await asked).json()).token).toBe(hers);
    await expect(page.getByText("Group not found")).toBeVisible();
    expect(sent.filter((m) => m.includes(hers))).toEqual([]);
  });
});
