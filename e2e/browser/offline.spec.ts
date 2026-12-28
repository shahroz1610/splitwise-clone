import type { Page } from "@playwright/test";
import { fillSignIn, openTab, signInAs, stat, twoFrames } from "../support/browser";
import { type Connection, expect, onDevice, test, untilKept } from "../support/connection";
import { createAccount, type Group, newGroup, newUser, PASSWORD } from "../support/fixtures";

async function flat(page: Page, currency = "EUR") {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "SecretFlat", currency, people: ["Ben", "Cleo"] });
  await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Anna, group.people.Ben], cents: 2000, description: "SecretDinner" });
  await signInAs(page, anna);
  return { anna, group };
}
const stateOf = (group: Group) => `/api/groups/${group.id}/state`;
/** Open the group and wait until it's on the device. */
async function open(page: Page, group: Group) {
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByText("SecretDinner")).toBeVisible();
  await untilKept(page, stateOf(group));
}

const note = (page: Page) => page.getByRole("status").filter({ hasText: "This is from" });
const waiting = (page: Page) => page.getByRole("region", { name: "Waiting to be sent" });
const dialog = (page: Page) => page.getByRole("dialog");
const save = (page: Page) => dialog(page).getByRole("button", { name: "Save", exact: true });
async function fill(page: Page, description: string, amount: string) {
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await dialog(page).getByLabel("Description").fill(description);
  await dialog(page).getByLabel("Amount (EUR)").fill(amount);
}
async function add(page: Page, description: string, amount = "9") {
  await fill(page, description, amount);
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
}
const saved = async (group: Group) => (await group.state()).expenses.map((e) => e.description).toSorted();
const focus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));

test("offline, the groups and an opened one are there as last loaded, with when that was", async ({ page, connection, context }) => {
  const { anna, group } = await flat(page);
  const never = await newGroup(anna, { name: "NeverOpened", people: ["Ben"] });
  await page.goto("/");
  await page.getByRole("link", { name: /SecretFlat/ }).click();
  await expect(page.getByText("SecretDinner")).toBeVisible();
  await untilKept(page, "/api/groups", stateOf(group));
  await expect(note(page)).toHaveCount(0);

  await connection.cut(context);
  await page.reload();
  await expect(note(page)).toContainText("No connection");
  await expect(note(page)).toContainText(String(new Date().getFullYear()));
  await expect(stat(page, "Your balance")).toHaveText("+€10.00");
  // The browser's own cache could hide that something is missing in ours, which the system clears less readily.
  const missing = await page.evaluate(async () => {
    const files = performance.getEntriesByType("resource").map((r) => new URL(r.name).pathname);
    const kept = await Promise.all(files.filter((f) => f.startsWith("/_next/static/")).map(async (f) => ((await caches.match(f)) ? null : f)));
    return { files: kept.length, missing: kept.filter(Boolean) };
  });
  expect(missing.files).toBeGreaterThan(3);
  expect(missing.missing).toEqual([]);

  await page.getByText("SecretDinner").click();
  await expect(dialog(page)).toContainText("Ben owes €10.00");
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await openTab(page, "Balances");
  await expect(page.getByRole("main")).toContainText("€10.00");
  await openTab(page, "Insights");
  await expect(page.getByRole("main")).toContainText("€20.00");
  await openTab(page, "Settings");
  await expect(page.getByText("Needs a connection", { exact: true })).toBeVisible();

  await page.goto("/");
  await expect(note(page)).toBeVisible();
  await page.getByRole("link", { name: /SecretFlat/ }).click();
  await expect(page.getByText("SecretDinner")).toBeVisible();
  await page.goto("/");
  await page.getByRole("link", { name: /NeverOpened/ }).click();
  await expect(page.getByText("This group wasn't opened on this device yet")).toBeVisible();
  await expect(page).toHaveURL(`/groups/${never.id}`);
  await page.getByRole("link", { name: "Your groups" }).click();
  await page.getByRole("link", { name: /NeverOpened/ }).click();
  await expect(page.getByText("This group wasn't opened on this device yet")).toBeVisible();

  // Back online it's noticed without doing anything.
  await connection.restore(context);
  await expect(page.getByRole("heading", { name: "NeverOpened" }).first()).toBeVisible();
  await expect(note(page)).toHaveCount(0);
});

test("an expense that's added offline waits, can be changed or discarded, and is sent once", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: /SecretFlat/ })).toBeVisible();
  await open(page, group);
  await connection.cut(context);
  await page.reload();
  await expect(note(page)).toBeVisible();
  await add(page, "Taxi", "9");
  await add(page, "Mistake", "5");
  await expect(waiting(page)).toContainText("no balance counts them yet");
  await expect(stat(page, "Your balance")).toHaveText("+€10.00");

  await page.reload();
  await expect(waiting(page)).toContainText("Taxi");
  await waiting(page).getByRole("button", { name: "Discard…" }).last().click();
  await waiting(page).getByRole("button", { name: "Discard", exact: true }).click();
  await expect(waiting(page)).not.toContainText("Mistake");
  await waiting(page).getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByLabel("Amount (EUR)")).toHaveValue("9.00");
  await dialog(page).getByLabel("Amount (EUR)").fill("12");
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(waiting(page)).toContainText("€12.00");
  await page.goto("/");
  await expect(waiting(page)).toContainText("SecretFlat");
  expect(await saved(group)).toEqual(["SecretDinner"]);

  await page.goto(`/groups/${group.id}`);
  await expect(waiting(page)).toContainText("Taxi");
  await connection.restore(context);
  await expect(waiting(page)).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("button", { name: /Taxi/ })).toContainText("€12.00");
  await page.reload();
  await expect(note(page)).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("button", { name: /Taxi/ })).toHaveCount(1);
  const { expenses, activity } = await group.state();
  expect(expenses.map((e) => [e.description, e.amount_cents])).toEqual(expect.arrayContaining([["Taxi", 1200]]));
  expect(expenses).toHaveLength(2);
  expect(activity.filter((a) => a.message.includes("Taxi"))).toHaveLength(1);
});

test("offline takes another currency with a typed rate, several payers and items, and leaves out what can't work", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await open(page, group);
  await connection.cut(context);
  await expect(note(page)).toBeVisible();

  await fill(page, "Night bus", "1000");
  await expect(dialog(page).getByText("Photos, scans and exchange rates need a connection.")).toBeVisible();
  await expect(dialog(page).getByLabel("Repeat")).toHaveCount(0);
  await dialog(page).getByLabel("Currency").selectOption("THB");
  await dialog(page).getByLabel("1 THB in EUR").fill("0.025");
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(waiting(page)).toContainText("€25.00");
  await waiting(page).getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByLabel("Currency")).toHaveValue("THB");
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);

  await fill(page, "Hotel", "60");
  await dialog(page).getByLabel("Paid by").selectOption("several");
  await dialog(page).getByLabel("Anna paid").fill("20");
  await dialog(page).getByLabel("Ben paid").fill("40");
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);

  await connection.restore(context);
  await expect(waiting(page)).toHaveCount(0);
  const { expenses } = await group.state();
  expect(expenses.find((e) => e.description === "Night bus")).toMatchObject({ amount_cents: 2500, original: { currency: "THB", rate: "0.025" } });
  expect(
    expenses
      .find((e) => e.description === "Hotel")!
      .payers.map((x) => x.paid_cents)
      .toSorted(),
  ).toEqual([2000, 4000]);
});

test("other changes say that they need a connection", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await open(page, group);
  await connection.cut(context);
  await expect(note(page)).toContainText("Anything else needs a connection.");
  await page.getByText("SecretDinner").click();
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(dialog(page).getByText("There's no connection. Try again once you're online.")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await openTab(page, "Settings");
  await page.getByRole("switch", { name: "Simplify debts" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "There's no connection." })).toBeVisible();
});

const isAdding = (method: string, path: string) => method === "POST" && path.endsWith("/expenses");

test("an answer that got lost doesn't lead to a second one", async ({ page, connection }) => {
  const { group } = await flat(page);
  await open(page, group);
  connection.happens = (method, path) => (isAdding(method, path) ? "lost" : null);
  await add(page, "Taxi");
  await expect(waiting(page)).toContainText("Taxi");
  await expect.poll(() => saved(group)).toEqual(["SecretDinner", "Taxi"]);
  connection.happens = () => null;
  await focus(page);
  await expect(waiting(page)).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("button", { name: /Taxi/ })).toHaveCount(1);
  expect(await saved(group)).toEqual(["SecretDinner", "Taxi"]);
});

test("closing the app while it's being sent doesn't either", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await open(page, group);
  await connection.cut(context);
  await add(page, "Taxi");
  connection.happens = (method, path) => (isAdding(method, path) ? "lost" : null);
  const reached = expect.poll(() => connection.arrived.filter((r) => r.startsWith("POST") && r.endsWith("/expenses")).length).toBeGreaterThan(0);
  await connection.restore(context);
  await reached;
  await page.close();
  connection.happens = () => null;
  const again = await context.newPage();
  await again.goto(`/groups/${group.id}`);
  await expect(again.getByRole("main").getByRole("button", { name: /Taxi/ })).toHaveCount(1);
  await expect.poll(async () => (await onDevice(again)).waiting).toEqual([]);
  expect(await saved(group)).toEqual(["SecretDinner", "Taxi"]);
});

test("two windows that come back online together send it once", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await open(page, group);
  const other = await context.newPage();
  await open(other, group);
  await connection.cut(context);
  await add(page, "Taxi");
  // The other one hears about it.
  await expect(waiting(other)).toContainText("Taxi");
  await connection.restore(context);
  await Promise.all([page, other].map((p) => expect(waiting(p)).toHaveCount(0)));
  expect(await saved(group)).toEqual(["SecretDinner", "Taxi"]);
});

test("one that was changed after an earlier try got through changes that one", async ({ page, connection }) => {
  const { group } = await flat(page);
  await open(page, group);
  connection.happens = (method, path) => (isAdding(method, path) ? "lost" : null);
  await add(page, "Taxi", "9");
  await waiting(page).getByRole("button", { name: "Change" }).click();
  await dialog(page).getByLabel("Amount (EUR)").fill("12");
  connection.happens = () => null;
  await save(page).click();
  await expect(dialog(page).getByText("Save again to change that one to what's here.")).toBeVisible();
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(waiting(page)).toHaveCount(0);
  const { expenses } = await group.state();
  expect(expenses).toHaveLength(2);
  expect(expenses.find((e) => e.description === "Taxi")!.amount_cents).toBe(1200);
});

test("one that was saved, deleted and corrected is known by its new id before it's sent", async ({ page, connection, context }) => {
  const { anna, group } = await flat(page);
  await open(page, group);
  connection.happens = (method, path) => (isAdding(method, path) ? "lost" : null);
  await add(page, "Taxi", "9");
  await expect.poll(() => saved(group)).toEqual(["SecretDinner", "Taxi"]);
  await anna.must("DELETE", group.path(`/expenses/${(await group.state()).expenses.find((e) => e.description === "Taxi")!.id}`));
  await connection.cut(context);
  await waiting(page).getByRole("button", { name: "Change" }).click();
  await dialog(page).getByLabel("Amount (EUR)").fill("12");
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
  connection.happens = () => null;
  await connection.restore(context);
  await expect(waiting(page)).toContainText("and has been deleted since.");

  // The app is closed while there's no answer yet.
  connection.happens = (method, path) => (isAdding(method, path) ? "silent" : null);
  await waiting(page).getByRole("button", { name: "Correct" }).click();
  await save(page).click();
  await expect.poll(() => saved(group)).toEqual(["SecretDinner", "Taxi"]);
  await page.close();
  connection.happens = () => null;
  const again = await context.newPage();
  await again.goto(`/groups/${group.id}`);
  await expect(again.getByRole("main").getByRole("button", { name: /Taxi/ })).toContainText("€12.00");
  await expect.poll(async () => (await onDevice(again)).waiting).toEqual([]);
  expect(await saved(group)).toEqual(["SecretDinner", "Taxi"]);
});

test("Balances says that something isn't counted, also with a connection, and leads there", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await open(page, group);
  await connection.cut(context);
  await add(page, "Taxi");
  const counted = page.getByRole("status").filter({ hasText: "counted here" });
  await expect(counted).toHaveCount(0);
  await openTab(page, "Balances");
  await expect(counted).toContainText("An expense on this device isn't counted here, because it isn't sent yet.");
  connection.happens = (method, path) => (isAdding(method, path) ? { status: 409, body: '{"error":"Ben is no longer in the group."}' } : null);
  await connection.restore(context);
  await expect(counted).toContainText("because it couldn't be saved.");
  await expect(note(page)).toHaveCount(0);
  await counted.getByRole("button", { name: "Show" }).click();
  await expect(waiting(page)).toContainText("Not saved: Ben is no longer in the group.");
  await expect(counted).toHaveCount(0);
  await openTab(page, "Insights");
  await expect(counted).toBeVisible();
});

test.describe("a notification about an expense that isn't in the copy yet", () => {
  /** Tap it with a connection so slow that the copy is shown first. */
  async function tap(page: Page, connection: Connection) {
    const { group } = await flat(page);
    await open(page, group);
    const id = await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], cents: 700, description: "Brunch" });
    connection.happens = (_method, path) => (path === stateOf(group) ? "hangs" : null);
    await page.goto(`/groups/${group.id}?expense=${id}`);
    await expect(note(page)).toContainText("Still loading");
    await expect(dialog(page)).toHaveCount(0);
    return async () => {
      connection.happens = () => null;
      await focus(page);
      await expect(page.getByRole("main").getByRole("button", { name: /Brunch/ })).toBeVisible();
    };
  }

  test("opens it once the latest is there, and only once", async ({ page, connection }) => {
    const answer = await tap(page, connection);
    await answer();
    await expect(dialog(page)).toContainText("Brunch");
    await expect(page).toHaveURL(/\/groups\/[^?]+$/);
    await dialog(page).getByRole("button", { name: "Close" }).click();
    const again = page.waitForResponse((r) => r.url().endsWith("/state"));
    await focus(page);
    await (await again).finished();
    await twoFrames(page);
    await expect(dialog(page)).toHaveCount(0);
  });

  test("doesn't open it any more after someone went to another tab or opened something else", async ({ page, connection }) => {
    let answer = await tap(page, connection);
    await openTab(page, "Balances");
    await openTab(page, "Expenses");
    await answer();
    await expect(dialog(page)).toHaveCount(0);

    answer = await tap(page, connection);
    await page.getByRole("button", { name: "Add expense" }).first().click();
    await dialog(page).getByLabel("Description").fill("Taxi");
    connection.happens = () => null;
    await focus(page);
    await expect(note(page)).toHaveCount(0);
    await expect(dialog(page).getByLabel("Description")).toHaveValue("Taxi");
    await expect(page).toHaveURL(/\/groups\/[^?]+$/);
  });
});

test("a refused one stays and says why, the others go on, and it can be corrected", async ({ page, connection, context }) => {
  const { anna, group } = await flat(page);
  await open(page, group);
  await connection.cut(context);
  await add(page, "WithCleo");
  await fill(page, "Without", "7");
  await dialog(page).getByRole("button", { name: "Exact" }).click();
  await dialog(page).getByLabel("Anna exact").fill("7");
  await dialog(page).getByLabel("Ben exact").fill("0");
  await dialog(page).getByLabel("Cleo exact").fill("0");
  await save(page).click();
  // Nobody with nothing to pay is on it.
  await expect(dialog(page)).toHaveCount(0);
  await anna.must("PATCH", group.path(`/members/${group.people.Cleo}`), { archived: true });

  await connection.restore(context);
  await expect(waiting(page)).toContainText("Not saved: Cleo is no longer in the group.");
  await expect(waiting(page)).not.toContainText("Without");
  expect(await saved(group)).toEqual(["SecretDinner", "Without"]);
  const tries = () => connection.arrived.filter((r) => r.startsWith("POST") && r.endsWith("/expenses")).length;
  const before = tries();
  await page.reload();
  await expect(waiting(page)).toContainText("Not saved");
  expect(tries()).toBe(before);

  await waiting(page).getByRole("button", { name: "Correct" }).click();
  await expect(dialog(page).getByText("Not saved: Cleo is no longer in the group.")).toBeVisible();
  await dialog(page).getByLabel("Description").fill("WithoutCleo");
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(waiting(page)).toHaveCount(0);
  expect(await saved(group)).toEqual(["SecretDinner", "Without", "WithoutCleo"]);
});

test("a refused one with someone who has been deleted shows them until they're replaced", async ({ page, connection, context }) => {
  const { anna, group } = await flat(page);
  const { Anna, Ben, Cleo } = group.people;
  await open(page, group);
  await connection.cut(context);
  await fill(page, "Lamp", "9");
  await dialog(page).getByLabel("Paid by").selectOption(Cleo);
  await dialog(page).getByRole("button", { name: "Ben" }).click();
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await anna.must("DELETE", group.path(`/members/${Cleo}`));
  await connection.restore(context);
  await expect(waiting(page)).toContainText("Not saved: One of the selected people no longer exists.");

  await waiting(page).getByRole("button", { name: "Correct" }).click();
  await expect(dialog(page).getByLabel("Paid by").locator("option:checked")).toHaveText("Deleted person (former member)");
  await expect(dialog(page).getByRole("button", { name: "Deleted person", pressed: true })).toBeVisible();
  // Saving it as it is can't work, and says so in the form.
  await save(page).click();
  await expect(dialog(page).getByText("One of the selected people no longer exists.", { exact: true })).toBeInViewport({ ratio: 0.95 });
  await dialog(page).getByLabel("Paid by").selectOption(Ben);
  await dialog(page).getByRole("button", { name: "Deleted person" }).click();
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(waiting(page)).toHaveCount(0);
  const lamp = (await group.state()).expenses.find((x) => x.description === "Lamp")!;
  expect([lamp.payers, lamp.splits].map((list) => list.map((x) => x.member_id))).toEqual([[Ben], [Anna]]);
});

test("removed from a group: nothing of it stays, except what was waiting, which says so", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  const ben = await newUser("Ben");
  await group.join(ben, "Ben");
  await page.context().clearCookies();
  await signInAs(page, ben);
  await page.goto("/");
  await expect(page.getByRole("link", { name: /SecretFlat/ })).toBeVisible();
  await open(page, group);
  await connection.cut(context);
  await add(page, "Taxi");
  await group.addPayment(group.people.Ben, group.people.Anna, 1000);
  await group.owner.must("PATCH", group.path(`/members/${group.people.Ben}`), { archived: true });
  await connection.restore(context);
  await expect(page.getByText("Group not found")).toBeVisible();
  await expect.poll(async () => (await onDevice(page)).copies).toEqual(["/api/groups"]);
  await connection.cut(context);
  await page.reload();
  await expect(page.getByText("This group wasn't opened on this device yet")).toBeVisible();
  await expect(page.getByText("SecretDinner")).toHaveCount(0);
  await page.goto("/");
  await expect(note(page)).toBeVisible();
  await expect(waiting(page)).toContainText("Taxi");
  await expect(page.getByRole("link", { name: /SecretFlat/ })).toHaveCount(0);
  await connection.restore(context);
  await expect(waiting(page)).toContainText("you're no longer in it");
  await waiting(page).getByRole("button", { name: "Discard…" }).click();
  await waiting(page).getByRole("button", { name: "Discard", exact: true }).click();
  await expect(waiting(page)).toHaveCount(0);
  expect((await onDevice(page)).waiting).toEqual([]);
});

test("signing out offline takes everything along, in all windows, after asking about what's waiting", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: /SecretFlat/ })).toBeVisible();
  await open(page, group);
  const other = await context.newPage();
  await open(other, group);
  await connection.cut(context);
  await add(page, "Taxi");

  const asked: string[] = [];
  let agree = false;
  page.on("dialog", (d) => {
    asked.push(d.message());
    return agree ? d.accept() : d.dismiss();
  });
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await signOut.click();
  await expect.poll(() => asked).toEqual([expect.stringContaining("hasn't been sent yet. If you sign out, it's lost.")]);
  await expect(waiting(page)).toContainText("Taxi");
  agree = true;
  await signOut.click();
  await expect(page.getByText("the session couldn't be ended for good")).toBeVisible();
  for (const p of [page, other]) {
    await expect(p.getByLabel("Email")).toBeVisible();
    await expect(p.getByText(/Secret|Taxi/)).toHaveCount(0);
  }
  expect(await onDevice(page)).toEqual({ copies: [], waiting: [] });
  expect((await context.cookies()).filter((c) => c.name.startsWith("sb-"))).toEqual([]);
  for (const path of ["/", `/groups/${group.id}`]) {
    await page.goto(path);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByText(/Secret|Taxi/)).toHaveCount(0);
  }
  await fillSignIn(page, "nobody@example.com", PASSWORD);
  await expect(page.getByText("There's no connection. Try again once you're online.")).toBeVisible();
});

test("the next person on the device sees nothing of the last one, whose waiting expenses are sent once they're back", async ({ page, connection, context }) => {
  const { anna, group } = await flat(page);
  const ben = await createAccount("Ben");
  await page.goto("/");
  await expect(page.getByRole("link", { name: /SecretFlat/ })).toBeVisible();
  await open(page, group);
  await connection.cut(context);
  await add(page, "Taxi");
  // The session ends without the Sign out button.
  await context.clearCookies();
  await page.goto("/");
  await expect(page.getByText("An expense that was added offline is still on this device.")).toBeVisible();
  await expect(page.getByText(/Secret|Taxi/)).toHaveCount(0);
  await expect.poll(async () => (await onDevice(page)).copies).toEqual([]);

  await connection.restore(context);
  await fillSignIn(page, ben.email, PASSWORD);
  await expect(page.getByText("No groups yet")).toBeVisible();
  await untilKept(page, "/api/groups");
  for (const online of [true, false]) {
    if (!online) await connection.cut(context);
    for (const path of [`/groups/${group.id}`, "/"]) {
      await page.goto(path);
      await expect(page.getByText(online ? /Group not found|No groups yet/ : /wasn't opened on this device yet|No groups yet/)).toBeVisible();
      expect(await page.content()).not.toMatch(/Secret|Taxi/);
    }
  }
  expect((await onDevice(page)).waiting).toHaveLength(1);
  expect(await saved(group)).toEqual(["SecretDinner"]);

  await connection.restore(context);
  await context.clearCookies();
  await page.goto("/");
  await fillSignIn(page, anna.email, PASSWORD);
  await expect(page.getByRole("link", { name: /SecretFlat/ })).toBeVisible();
  await expect.poll(() => saved(group)).toEqual(["SecretDinner", "Taxi"]);
  await expect.poll(async () => (await onDevice(page)).waiting).toEqual([]);
});

test("signing out keeps what someone else has waiting, and neither asks about it nor shows it", async ({ page, connection, context }) => {
  const { anna, group } = await flat(page);
  const ben = await createAccount("Ben");
  await open(page, group);
  await connection.cut(context);
  await add(page, "Taxi");
  await context.clearCookies();
  await connection.restore(context);
  await page.goto("/");
  await fillSignIn(page, ben.email, PASSWORD);
  await expect(page.getByText("No groups yet")).toBeVisible();

  const asked: string[] = [];
  page.on("dialog", (d) => {
    asked.push(d.message());
    return d.accept();
  });
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByText("An expense that was added offline is still on this device.")).toBeVisible();
  await expect(page.getByText(/Secret|Taxi/)).toHaveCount(0);
  expect(asked).toEqual([]);
  expect(await onDevice(page)).toMatchObject({ copies: [], waiting: [{}] });
  await fillSignIn(page, anna.email, PASSWORD);
  await expect.poll(() => saved(group)).toEqual(["SecretDinner", "Taxi"]);
  await expect.poll(async () => (await onDevice(page)).waiting).toEqual([]);
});

test("an answer that comes late, here or in another window, doesn't bring the sign-in back", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await open(page, group);
  const other = await context.newPage();
  await open(other, group);
  const cookies = (await context.cookies()).filter((c) => c.name.startsWith("sb-"));
  expect(cookies.length).toBeGreaterThan(0);
  // The server renews the sign-in with its answer, while signing out doesn't get through. The next page takes a while, so there's time for that.
  const headers = { "set-cookie": cookies.map((c) => `${c.name}=${c.value}; path=/; max-age=9999`) };
  let slow = 0;
  connection.happens = (_method, path) => {
    if (path === "/auth/signout") return "breaks";
    if (path !== stateOf(group)) return { status: 503, body: "", type: "text/html", wait: 2500 };
    slow++;
    return { status: 500, body: "{}", headers, wait: 1200 };
  };
  await Promise.all([focus(page), focus(other)]);
  await expect.poll(() => slow).toBe(2);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForTimeout(3000);
  connection.happens = () => null;
  expect((await context.cookies()).filter((c) => c.name.startsWith("sb-"))).toEqual([]);
  for (const p of [page, other]) {
    await p.goto(`/groups/${group.id}`);
    await expect(p.getByLabel("Email")).toBeVisible();
  }
});

test("a session that ended is also noticed on the sign-in screen of an invite link", async ({ page, context }) => {
  const { group } = await flat(page);
  await open(page, group);
  await context.clearCookies();
  await page.goto(`/join/${await group.inviteCode()}`);
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect.poll(async () => (await onDevice(page)).copies).toEqual([]);
});

test("a server error isn't hidden behind a copy, and a slow answer shows it in the meantime", async ({ page, connection }) => {
  const { group } = await flat(page);
  await open(page, group);
  connection.happens = (_method, path) => (path === stateOf(group) ? { status: 500, body: '{"error":"The database is asleep."}' } : null);
  await page.reload();
  await expect(page.getByText("The database is asleep.")).toBeVisible();
  await expect(page.getByText("SecretDinner")).toHaveCount(0);

  connection.happens = (_method, path) => (path === stateOf(group) ? "hangs" : null);
  await page.reload();
  await expect(note(page)).toContainText("Still loading");
  await expect(page.getByText("SecretDinner")).toBeVisible();
  // Then the page itself doesn't come either.
  connection.happens = () => "hangs";
  await page.reload();
  await expect(page.getByText("SecretDinner")).toBeVisible();
  connection.happens = () => null;
  await note(page).getByRole("button", { name: "Try again" }).click();
  await expect(note(page)).toHaveCount(0);
});

test("a new version of the app replaces what's kept of the old one, and what's waiting stays", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  // The service worker of an old version, which kept pages by their address.
  const old = "self.addEventListener('install', (e) => e.waitUntil(caches.open('splitwisely-v4').then((c) => c.put('/pick', new Response('old')))));";
  connection.happens = (_method, path) => (path === "/sw.js" ? { status: 200, body: old, type: "text/javascript" } : null);
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(["splitwisely-v4"]);
  connection.happens = () => null;
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update());
  await open(page, group);
  await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(["splitwisely-v5"]);

  await connection.cut(context);
  await add(page, "Taxi");
  // The next version has another page, with a file of its own, and that one can't be loaded at first.
  await connection.restore(context);
  const kept = () =>
    page.evaluate(async () => ({
      page: ((await (await caches.match("/offline"))?.text()) ?? "").includes("new.js"),
      file: Boolean(await caches.match("/_next/static/new.js")),
    }));
  const next = { status: 200, body: '<html><script src="/_next/static/new.js"></script>New version</html>', type: "text/html" };
  connection.happens = (method, path) =>
    path === "/offline" ? next : path === "/_next/static/new.js" ? { status: 500, body: "" } : isAdding(method, path) ? { status: 503, body: "{}" } : null;
  await page.reload();
  await expect(waiting(page)).toContainText("Taxi");
  expect(await kept()).toEqual({ page: false, file: false });
  connection.happens = (method, path) =>
    path === "/offline" ? next : path === "/_next/static/new.js" ? { status: 200, body: "", type: "text/javascript" } : isAdding(method, path) ? { status: 503, body: "{}" } : null;
  await page.reload();
  await expect.poll(kept).toEqual({ page: true, file: true });
  // Nothing of the version before is left.
  expect(await page.evaluate(async () => (await (await caches.open("splitwisely-v5")).keys()).map((r) => new URL(r.url).pathname).sort())).toEqual([
    "/_next/static/new.js",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/offline",
  ]);
  await expect(waiting(page)).toContainText("Taxi");
  connection.happens = () => null;
  await focus(page);
  await expect(waiting(page)).toHaveCount(0);
  expect(await saved(group)).toEqual(["SecretDinner", "Taxi"]);
});

test("storage that doesn't work: nothing claims to be kept, and online it's as always", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await context.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("Not here.", "SecurityError");
    };
  });
  await page.goto(`/groups/${group.id}`);
  await add(page, "Online");
  await expect(page.getByRole("main").getByRole("button", { name: /Online/ })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await connection.cut(context);
  await fill(page, "Taxi", "9");
  await save(page).click();
  await expect(dialog(page).getByText("this device couldn't keep the expense")).toBeVisible();
  await connection.restore(context);
  await save(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await saved(group)).toEqual(["Online", "SecretDinner", "Taxi"]);
});

test("storage that takes too long doesn't keep it later after all, so entering it again doesn't make it two", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await open(page, group);
  await fill(page, "Taxi", "9");
  await connection.cut(context);
  // Another window is at it for a while.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const asked = indexedDB.open("splitwisely");
      asked.onsuccess = () => resolve(asked.result);
    });
    const store = db.transaction(["waiting", "since"], "readwrite").objectStore("since");
    const until = Date.now() + 4000;
    const goOn = () => {
      if (Date.now() < until) store.get("now").onsuccess = goOn;
      else db.close();
    };
    goOn();
  });
  await save(page).click();
  await expect(dialog(page).getByText("this device couldn't keep the expense")).toBeVisible();
  page.on("dialog", (d) => d.accept());
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(1500);
  expect((await onDevice(page)).waiting).toEqual([]);
  await add(page, "Taxi");
  await connection.restore(context);
  await expect(waiting(page)).toHaveCount(0);
  expect(await saved(group)).toEqual(["SecretDinner", "Taxi"]);
});

test("what's waiting is sent soon after, if the device didn't say what that is while the page was loading", async ({ page, connection, context }) => {
  test.setTimeout(60_000);
  const { group } = await flat(page);
  await open(page, group);
  await connection.cut(context);
  await add(page, "Taxi");
  await connection.restore(context);
  // Not by the page that's open now.
  connection.happens = (method, path) => (isAdding(method, path) ? "breaks" : null);
  const other = await context.newPage();
  await other.goto("/sw.js");
  await other.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const asked = indexedDB.open("splitwisely");
      asked.onsuccess = () => resolve(asked.result);
    });
    const store = db.transaction(["waiting", "since"], "readwrite").objectStore("since");
    const until = Date.now() + 8000;
    const goOn = () => {
      if (Date.now() < until) store.get("now").onsuccess = goOn;
      else db.close();
    };
    goOn();
  });
  await page.reload();
  await expect(page.getByText("SecretDinner")).toBeVisible();
  connection.happens = () => null;
  await page.waitForTimeout(6500);
  expect(await saved(group)).toEqual(["SecretDinner"]);
  await expect.poll(() => saved(group), { timeout: 30_000 }).toEqual(["SecretDinner", "Taxi"]);
  await expect(waiting(page)).toHaveCount(0);
});

test("storage that doesn't answer doesn't hold up loading and saving", async ({ page, connection, context }) => {
  const { group } = await flat(page);
  await context.addInitScript(() => {
    IDBFactory.prototype.open = () => ({}) as IDBOpenDBRequest;
  });
  // It's given up after 3 seconds.
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByText("SecretDinner")).toBeVisible({ timeout: 2000 });
  await fill(page, "Taxi", "9");
  await save(page).click();
  await expect.poll(() => connection.arrived.filter((r) => isAdding(...(r.split(" ") as [string, string]))).length, { timeout: 1500 }).toBe(1);
  await expect(dialog(page)).toHaveCount(0);
});

test.describe("in a browser tab", () => {
  test.use({ installed: false });

  test("nothing is kept, and saving again after a lost answer saves it once", async ({ page, connection, context }) => {
    const { group } = await flat(page);
    await page.goto(`/groups/${group.id}`);
    await expect(page.getByText("SecretDinner")).toBeVisible();
    connection.happens = (method, path) => (isAdding(method, path) ? "lost" : null);
    await fill(page, "Taxi", "9");
    await save(page).click();
    await expect(dialog(page).getByText("it won't be there twice")).toBeVisible();
    connection.happens = () => null;
    await save(page).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await saved(group)).toEqual(["SecretDinner", "Taxi"]);
    expect(await onDevice(page)).toEqual({ copies: [], waiting: [] });

    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/offline")))).toBe(true);
    await connection.cut(context);
    await page.reload();
    await expect(page.getByText("Only the installed app keeps a copy")).toBeVisible();
    await expect(page.getByText("SecretDinner")).toHaveCount(0);
  });
});
