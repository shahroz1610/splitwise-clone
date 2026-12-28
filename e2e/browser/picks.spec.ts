import type { Browser, BrowserContextOptions, Page, Response } from "@playwright/test";
import { expect, holdNext, INTERCEPT, newTab, signInAs, test, twoFrames } from "../support/browser";
import { Client } from "../support/client";
import { itemized, newGroup, newUser } from "../support/fixtures";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

async function dinner() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  const { Anna } = group.people;
  const bill = itemized({
    paidBy: Anna,
    items: [
      ["Pasta", 1200, [Anna]],
      ["Pizza", 1000, [Anna]],
      ["Wine", 1800, [Anna]],
    ],
    tip: 400,
  });
  const id: string = (await anna.must("POST", group.path("/expenses"), bill)).id;
  const path = group.path(`/expenses/${id}`);
  const share = async () => `/pick#${(await anna.must("POST", `${path}/link`, {})).link.token}`;
  const shares = async () => Object.fromEntries((await group.state()).expenses[0].splits.map((s) => [s.member_id, s.share_cents]));
  return { anna, group, id, path, bill, share, shares };
}

/** A browser that has never been here, on a phone, with nobody signed in. */
async function visit(browser: Browser, url: string, options: BrowserContextOptions = {}) {
  const context = await browser.newContext(options);
  const page = await newTab(context);
  await page.goto(url);
  return page;
}
const person = (page: Page, name: string) => page.getByRole("group", { name: "Who are you?" }).getByRole("button", { name });
const item = (page: Page, name: string) => page.getByRole("list", { name: "Items" }).getByRole("listitem").filter({ hasText: name });
const tick = (page: Page, name: string) => item(page, name).locator("label").tap();
const box = (page: Page, name: string) => item(page, name).getByRole("checkbox");
const saved = (page: Page) => page.getByText("Saved.", { exact: true });
/** Pick for someone on another phone, straight through the API. */
async function pickElsewhere(url: string, member_id: string, names: string[]) {
  const visitor = new Client();
  const token = url.split("#")[1];
  const { bill, version, picks } = await visitor.must("POST", "/api/picks/open", { token });
  const item_ids = bill.items.filter((i: { name: string }) => names.includes(i.name)).map((i: { id: string }) => i.id);
  await visitor.must("PUT", "/api/picks", { token, member_id, item_ids, version, seen: picks[member_id] ?? [] });
}
/** As when someone comes back to the page. */
const comeBack = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event("focus")));
/** From now on, refreshes get their answer from the server right away, but the page only gets each when the function for it is called. */
async function holdRefreshes(page: Page) {
  await expect(person(page, "Ben")).toBeVisible();
  const held: (() => Promise<void>)[] = [];
  await page.route("**/api/picks/open", async (route) => {
    const response = await route.fetch();
    await new Promise<void>((go) =>
      held.push(async () => {
        const answer = page.waitForResponse("**/api/picks/open");
        go();
        await (await answer).finished();
        await twoFrames(page);
      }),
    );
    await route.fulfill({ response });
  });
  return async () => {
    const n = held.length;
    await comeBack(page);
    await expect.poll(() => held.length).toBe(n + 1);
    return held[n];
  };
}
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true });

test("share a bill, let two people pick without an account, and use what they picked", async ({ page, browser }) => {
  const { anna, group, id, shares } = await dinner();
  const { Anna, Ben, Cleo } = group.people;
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}?expense=${id}`);
  const details = page.getByRole("dialog", { name: "Expense details" });
  await details.getByRole("button", { name: "Let people pick what they had" }).click();
  await expect(details.getByText("Nobody has picked yet.")).toBeVisible();
  await expect(details.getByRole("button", { name: "Use these picks" })).toBeDisabled();
  const url = await details.getByLabel("Link to pick items").inputValue();
  expect(new URL(url)).toMatchObject({ pathname: "/pick", hash: expect.stringMatching(/^#[0-9a-f]{32}$/) });
  await details.getByRole("button", { name: "Copy" }).click();
  await expect(details.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  const phone = await visit(browser, url);
  const sent: string[] = [];
  phone.on("request", (r) => sent.push(`${r.url()} ${r.headers().referer ?? ""}`));
  await expect(phone.getByRole("heading", { name: "Dinner" })).toBeVisible();
  await expect(phone.getByText("€44.00")).toBeVisible();
  // Nothing can be ticked before saying who it's for.
  await expect(box(phone, "Pasta")).toBeDisabled();
  await expect(save(phone)).toBeDisabled();
  await person(phone, "Ben").tap();
  await tick(phone, "Pasta");
  await tick(phone, "Wine");
  // 30.00 of 40.00, and as much of the tip.
  await expect(phone.getByText("You'd owe €33.00")).toBeVisible();
  await save(phone).tap();
  await expect(phone.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(save(phone)).toBeDisabled();

  // The next one on the same phone. The wine is shared now.
  await person(phone, "Cleo").tap();
  await expect(item(phone, "Pasta")).toContainText("Ben");
  await expect(item(phone, "Pizza")).toContainText("Nobody yet");
  await expect(box(phone, "Wine")).not.toBeChecked();
  await tick(phone, "Wine");
  await expect(item(phone, "Wine")).toContainText("Ben too");
  await expect(phone.getByText("You'd owe €9.90")).toBeVisible();
  await save(phone).tap();
  await expect(phone.getByText("Saved.", { exact: true })).toBeVisible();
  await phone.reload();
  await expect(person(phone, "Cleo").getByLabel("has picked")).toBeVisible();
  await expect(item(phone, "Wine")).toContainText("Ben and Cleo");
  // The secret only ever went into the body of a request.
  expect(sent.length).toBeGreaterThan(2);
  expect(sent.filter((line) => line.includes(new URL(url).hash.slice(1)))).toEqual([]);

  expect(await shares()).toEqual({ [Anna]: 4400 });
  await page.goto(`/groups/${group.id}?expense=${id}`);
  await expect(details.getByText("Ben and Cleo have picked.")).toBeVisible();
  await expect(details.getByText("Nobody picked Pizza.")).toBeVisible();
  await details.getByRole("button", { name: "Use these picks" }).click();
  const form = page.getByRole("dialog");
  await expect(form.getByText("Nobody is on “Pizza”. Choose who had it.")).toBeVisible();
  const row = (n: number) => form.getByRole("list", { name: "Items" }).locator("> li").nth(n);
  await expect(row(0).getByRole("button", { pressed: true })).toHaveText([/Ben$/]);
  await expect(row(1).getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(row(2).getByRole("button", { pressed: true })).toHaveText([/Ben$/, /Cleo$/]);
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form.getByText("Item 2 (“Pizza”): choose who had it.", { exact: true })).toBeVisible();
  await row(1).getByRole("button", { name: "Anna", exact: true }).tap();
  await expect(form.getByText("Nobody is on")).toBeHidden();
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toBeHidden();
  expect(await shares()).toEqual({ [Anna]: 1100, [Ben]: 2310, [Cleo]: 990 });

  await phone.reload();
  await expect(phone.getByText("This link doesn't work any more")).toBeVisible();
  await page.goto(`/groups/${group.id}?expense=${id}`);
  await expect(details.getByRole("button", { name: "Let people pick what they had" })).toBeVisible();
});

test("an old page is told that the bill changed, and saves nothing for something else", async ({ browser }) => {
  const { anna, group, path, bill, share } = await dinner();
  const url = await share();
  const page = await visit(browser, url);
  await person(page, "Ben").tap();
  for (const name of ["Pasta", "Pizza", "Wine"]) await tick(page, name);
  const { items } = await anna.must("GET", `${path}/bill`);
  const [pasta, pizza, wine] = items;
  const { Anna } = group.people;
  const changed = [
    { id: null, name: "Soup", amount_cents: 500, member_ids: [Anna] },
    { id: pizza.id, name: "Lobster", amount_cents: 400, member_ids: [Anna] },
    { id: wine.id, name: "Wine", amount_cents: 3600, member_ids: [Anna] },
  ];
  expect(pasta.name).toBe("Pasta");
  await anna.must("PUT", path, { ...bill, amount_cents: 4900, payers: [{ member_id: Anna, paid_cents: 4900 }], bill: { ...bill.bill, items: changed } });
  await save(page).tap();
  await expect(page.getByText("The bill or the group was changed in the meantime. Nothing was saved.")).toBeVisible();
  await expect(item(page, "Soup")).toContainText("Changed");
  await expect(item(page, "Pasta")).toHaveCount(0);
  // The pizza is another item now, with another name and amount.
  await expect(item(page, "Lobster")).toContainText("Changed");
  await expect(box(page, "Lobster")).not.toBeChecked();
  await expect(item(page, "Wine")).toContainText("Changed");
  await expect(box(page, "Wine")).toBeChecked();
  expect((await anna.must("GET", `${path}/link`)).link.picks).toEqual({});
  await save(page).tap();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  expect((await anna.must("GET", `${path}/link`)).link.picks).toEqual({ [group.people.Ben]: [wine.id] });
});

test("it asks before replacing what someone picked, also if that happened in the meantime", async ({ browser }) => {
  const { share } = await dinner();
  const url = await share();
  const [one, two] = [await visit(browser, url), await visit(browser, url)];
  await person(two, "Ben").tap();
  await tick(two, "Pizza");
  await person(one, "Ben").tap();
  await tick(one, "Pasta");
  await save(one).tap();
  await expect(one.getByText("Saved.", { exact: true })).toBeVisible();

  await save(two).tap();
  await expect(two.getByText("Someone else just picked for the same person. Nothing was saved.")).toBeVisible();
  await expect(box(two, "Pizza")).toBeChecked();
  await save(two).tap();
  await expect(two.getByText("Replace what was picked for Ben?")).toBeVisible();
  await two.getByRole("button", { name: "Go back" }).tap();
  await expect(save(two)).toBeVisible();
  await save(two).tap();
  await two.getByRole("button", { name: "Replace" }).tap();
  await expect(two.getByText("Saved.", { exact: true })).toBeVisible();

  // Someone who comes later sees what's there, and is asked too. Whoever saved can go on without that.
  await one.reload();
  await person(one, "Ben").tap();
  await expect(one.getByText("Something was picked for Ben already.")).toBeVisible();
  await expect(box(one, "Pizza")).toBeChecked();
  await expect(box(one, "Pasta")).not.toBeChecked();
  await tick(two, "Wine");
  await save(two).tap();
  await expect(two.getByText("Saved.", { exact: true })).toBeVisible();
});

test("a link that ended says so, and gets into no cache", async ({ browser, page }) => {
  const { anna, path, share } = await dinner();
  const url = await share();
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "Dinner" })).toBeVisible();
  // Once the service worker is in charge, it comes by.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Dinner" })).toBeVisible();
  const cached = await page.evaluate(async () => {
    const all = await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map((r) => r.url)));
    return all.flat();
  });
  expect(cached.filter((u) => /\/pick|\/api\//.test(u))).toEqual([]);

  await person(page, "Ben").tap();
  await tick(page, "Pasta");
  await anna.must("DELETE", `${path}/link`);
  await save(page).tap();
  const ended = page.getByText("This link doesn't work any more");
  await expect(ended).toBeVisible();
  await expect(page.getByText("Dinner")).toHaveCount(0);
  const text = await page.getByRole("main").innerText();
  for (const other of ["/pick", `/pick#${"0".repeat(32)}`, "/pick#x"]) {
    const visitor = await visit(browser, other);
    await expect(visitor.getByText("This link doesn't work any more")).toBeVisible();
    expect(await visitor.getByRole("main").innerText()).toBe(text);
  }
});

test("replace the link and turn it off", async ({ page }) => {
  const { anna, group, id, share } = await dinner();
  const old = await share();
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}?expense=${id}`);
  const details = page.getByRole("dialog", { name: "Expense details" });
  const field = details.getByLabel("Link to pick items");
  await expect(field).toHaveValue(new RegExp(`${old}$`));
  await details.getByRole("button", { name: "Replace link" }).click();
  await expect(details.getByText("The current link will stop working. Picks are kept.")).toBeVisible();
  await details.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(field).not.toHaveValue(new RegExp(`${old}$`));
  await details.getByRole("button", { name: "Turn off" }).click();
  await details.getByRole("button", { name: "Keep" }).click();
  await details.getByRole("button", { name: "Turn off" }).click();
  await details.getByRole("button", { name: "Turn off" }).click();
  await expect(details.getByRole("button", { name: "Let people pick what they had" })).toBeVisible();
});

test.describe("while using the picks", () => {
  test.use(INTERCEPT);

  test("someone picks something else: it says so, and saving again goes on with what's there", async ({ page, browser }) => {
    const { anna, group, id, path, share, shares } = await dinner();
    const { Anna, Ben } = group.people;
    const visitor = await visit(browser, await share());
    await person(visitor, "Ben").tap();
    for (const name of ["Pasta", "Pizza", "Wine"]) await tick(visitor, name);
    await save(visitor).tap();
    await expect(visitor.getByText("Saved.", { exact: true })).toBeVisible();
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}?expense=${id}`);
    await page.getByRole("button", { name: "Use these picks" }).click();
    const form = page.getByRole("dialog");
    await expect(form.getByText("The people on the items are the ones who picked them.")).toBeVisible();

    await tick(visitor, "Wine");
    await save(visitor).tap();
    await expect(visitor.getByText("Saved.", { exact: true })).toBeVisible();
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(form.getByText("Someone changed what they picked since you opened this.")).toBeVisible();
    expect(await shares()).toEqual({ [Anna]: 4400 });
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(form).toBeHidden();
    expect(await shares()).toEqual({ [Ben]: 4400 });
    expect((await anna.must("GET", `${path}/link`)).link).toBeNull();
  });
});

test.describe("a refresh whose answer takes a while", () => {
  /** Ben has picked the pasta and the pizza, and the page is open on a phone. */
  async function opened(browser: Browser) {
    const { group, share } = await dinner();
    const url = await share();
    await pickElsewhere(url, group.people.Ben, ["Pasta", "Pizza"]);
    const page = await visit(browser, url, INTERCEPT);
    const refresh = await holdRefreshes(page);
    const expectTicked = async (...names: string[]) => {
      for (const name of ["Pasta", "Pizza", "Wine"]) await expect(box(page, name)).toBeChecked({ checked: names.includes(name) });
    };
    return { page, refresh, expectTicked };
  }

  test("doesn't undo the choice of a person", async ({ browser }) => {
    const { page, refresh, expectTicked } = await opened(browser);
    const answer = await refresh();
    await person(page, "Ben").tap();
    await answer();
    await expect(person(page, "Ben")).toHaveAttribute("aria-pressed", "true");
    await expectTicked("Pasta", "Pizza");
  });

  test("doesn't undo an untick", async ({ browser }) => {
    const { page, refresh, expectTicked } = await opened(browser);
    await person(page, "Ben").tap();
    const answer = await refresh();
    await tick(page, "Pasta");
    await answer();
    await expectTicked("Pizza");
  });

  test("doesn't undo a tick, which is what gets saved", async ({ browser }) => {
    const { page, refresh, expectTicked } = await opened(browser);
    await person(page, "Cleo").tap();
    await tick(page, "Pasta");
    const answer = await refresh();
    await tick(page, "Wine");
    await answer();
    await expectTicked("Pasta", "Wine");
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
    const sent = page.waitForRequest((r) => r.method() === "PUT");
    await save(page).tap();
    expect((await sent).postDataJSON().item_ids).toHaveLength(2);
    await expect(saved(page)).toBeVisible();
    await expectTicked("Pasta", "Wine");
  });

  test("doesn't undo what was saved, or a later refresh", async ({ browser }) => {
    const { group, share } = await dinner();
    const url = await share();
    const page = await visit(browser, url, INTERCEPT);
    // Before holding refreshes, whose address starts the same.
    const letGo = await holdNext(page, "PUT", "/api/picks");
    const refresh = await holdRefreshes(page);
    await person(page, "Ben").tap();
    await tick(page, "Pasta");
    const beforeSave = await refresh();
    await save(page).tap();
    await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();
    // The answer comes while it's still being saved, from before that.
    await beforeSave();
    await expect(box(page, "Pasta")).toBeChecked();
    await letGo();
    await expect(saved(page)).toBeVisible();
    await expect(box(page, "Pasta")).toBeChecked();

    const early = await refresh();
    await pickElsewhere(url, group.people.Cleo, ["Pizza"]);
    const late = await refresh();
    await late();
    await expect(item(page, "Pizza")).toContainText("Cleo");
    await early();
    await expect(item(page, "Pizza")).toContainText("Cleo");
  });
});

test("it says so when someone else changed what was picked for me, asks before replacing that, and moves there", async ({ browser }) => {
  const { group, share } = await dinner();
  const url = await share();
  const page = await visit(browser, url);
  await person(page, "Ben").tap();
  await tick(page, "Pasta");
  await save(page).tap();
  await expect(saved(page)).toBeVisible();
  await tick(page, "Wine");
  await pickElsewhere(url, group.people.Ben, ["Pizza"]);
  await comeBack(page);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("What was picked for Ben was changed in the meantime.");
  await expect(box(page, "Pasta")).toBeChecked();
  await expect(box(page, "Wine")).toBeChecked();
  await save(page).tap();
  const question = page.getByRole("group", { name: "Replace what was picked for Ben?" });
  await expect(question).toBeFocused();
  // Someone changes it once more while it asks: that's another question.
  await pickElsewhere(url, group.people.Ben, ["Pasta"]);
  await comeBack(page);
  await expect(question).toBeHidden();
  await save(page).tap();
  await question.getByRole("button", { name: "Replace" }).tap();
  await expect(saved(page)).toBeVisible();
  await expect(page.getByRole("status")).toBeFocused();
});

test.describe("using picks of someone who was added since the group was loaded", () => {
  test.use(INTERCEPT);

  async function eva(page: Page) {
    const d = await dinner();
    const url = await d.share();
    await signInAs(page, d.anna);
    await page.goto(`/groups/${d.group.id}?expense=${d.id}`);
    await expect(page.getByText("Nobody has picked yet.")).toBeVisible();
    await pickElsewhere(url, d.group.people.Ben, ["Pasta"]);
    // Coming back shows Ben's picks. Eva is only added after that.
    await comeBack(page);
    await expect(page.getByText("Ben has picked.")).toBeVisible();
    const { id } = await d.anna.must("POST", d.group.path("/members"), { name: "Eva" });
    await pickElsewhere(url, id, ["Pizza", "Wine"]);
    return { ...d, id };
  }

  /** Come back, and wait until the page has the group, and after that the link, which it only asks for then. */
  async function comeBackAndLoad(page: Page) {
    let loaded = false;
    const listen = (r: Response) => {
      if (r.url().endsWith("/state")) loaded = true;
    };
    page.on("response", listen);
    const link = page.waitForRequest((r) => loaded && r.url().endsWith("/link"));
    await comeBack(page);
    await (await (await link).response())!.finished();
    page.off("response", listen);
    await twoFrames(page);
  }

  test("shows them on the items and what they owe", async ({ page }) => {
    const { group, shares, id } = await eva(page);
    await page.getByRole("button", { name: "Use these picks" }).click();
    const form = page.getByRole("dialog");
    const row = (n: number) => form.getByRole("list", { name: "Items" }).locator("> li").nth(n);
    for (const n of [1, 2]) await expect(row(n).getByRole("button", { pressed: true })).toHaveText([/Eva$/]);
    await expect(form.getByRole("list", { name: "What each person owes" }).getByRole("listitem")).toHaveText([/Ben€13\.20/, /Eva€30\.80/]);
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(form).toBeHidden();
    expect(await shares()).toEqual({ [group.people.Ben]: 1320, [id]: 3080 });
  });

  test("doesn't open the form if they can't be loaded", async ({ page }) => {
    await eva(page);
    await page.route("**/state", (route) => route.abort());
    await page.getByRole("button", { name: "Use these picks" }).click();
    await expect(page.getByText("Couldn't load everyone who picked. Try again.")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Expense details" })).toBeVisible();
    await page.unrouteAll({ behavior: "wait" });

    // Someone it still doesn't know after loading the group. What it says stays, although that also loads the link again.
    await page.route("**/state", async (route) => {
      const response = await route.fetch();
      const state = await response.json();
      await route.fulfill({ json: { ...state, members: state.members.filter((m: { name: string }) => m.name !== "Eva") } });
    });
    await comeBackAndLoad(page);
    await expect(page.getByText("Couldn't load everyone who picked. Try again.")).toBeVisible();
    await page.getByRole("button", { name: "Use these picks" }).click();
    await expect(page.getByRole("button", { name: "Use these picks" })).toBeEnabled();
    await comeBackAndLoad(page);
    await expect(page.getByText("Couldn't load everyone who picked. Try again.")).toBeVisible();
    await page.unrouteAll({ behavior: "wait" });
    await page.getByRole("button", { name: "Use these picks" }).click();
    await expect(page.getByText("The people on the items are the ones who picked them.")).toBeVisible();
  });
});

test("replacing someone's picks is asked about, also if they changed while someone else was chosen", async ({ browser }) => {
  const { group, share } = await dinner();
  const url = await share();
  const page = await visit(browser, url);
  await person(page, "Ben").tap();
  await tick(page, "Pasta");
  await save(page).tap();
  await expect(saved(page)).toBeVisible();
  await person(page, "Cleo").tap();
  await pickElsewhere(url, group.people.Ben, ["Pizza"]);
  await comeBack(page);
  await expect(item(page, "Pizza")).toContainText("Ben");
  await person(page, "Ben").tap();
  await tick(page, "Wine");
  await save(page).tap();
  await expect(page.getByText("Replace what was picked for Ben?")).toBeVisible();
});

test("saving again works if only the answer got lost", async ({ browser }) => {
  const { share } = await dinner();
  const page = await visit(browser, await share(), INTERCEPT);
  await page.route("**/api/picks", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await person(page, "Ben").tap();
  await tick(page, "Pasta");
  await save(page).tap();
  await expect(save(page)).toBeEnabled();
  await expect(saved(page)).toBeHidden();
  await page.unrouteAll({ behavior: "wait" });
  await save(page).tap();
  await expect(saved(page)).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
});

test("an older service worker's copy of the page goes", async ({ page }) => {
  await page.goto("/icons/icon-192.png");
  await page.evaluate(async () => (await caches.open("splitwisely-v3")).put("/pick", new Response("old")));
  await page.goto("/pick#x");
  await expect.poll(() => page.evaluate(() => caches.has("splitwisely-v3"))).toBe(false);
});
