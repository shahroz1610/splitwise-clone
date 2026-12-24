import type { Browser, Page } from "@playwright/test";
import { expect, INTERCEPT, signInAs, test } from "../support/browser";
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
async function visit(browser: Browser, url: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
const person = (page: Page, name: string) => page.getByRole("group", { name: "Who are you?" }).getByRole("button", { name });
const item = (page: Page, name: string) => page.getByRole("list", { name: "Items" }).getByRole("listitem").filter({ hasText: name });
const tick = (page: Page, name: string) => item(page, name).locator("label").tap();
const box = (page: Page, name: string) => item(page, name).getByRole("checkbox");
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
  await tick(page, "Pasta");
  await tick(page, "Wine");
  const { items } = await anna.must("GET", `${path}/bill`);
  const [pasta, , wine] = items;
  const { Anna } = group.people;
  const changed = [
    { id: null, name: "Soup", amount_cents: 500, member_ids: [Anna] },
    { id: wine.id, name: "Two bottles of wine", amount_cents: 3600, member_ids: [Anna] },
  ];
  expect(pasta.name).toBe("Pasta");
  await anna.must("PUT", path, { ...bill, amount_cents: 4500, payers: [{ member_id: Anna, paid_cents: 4500 }], bill: { ...bill.bill, items: changed } });
  await save(page).tap();
  await expect(page.getByText("The bill or the group was changed in the meantime. Nothing was saved.")).toBeVisible();
  await expect(item(page, "Soup")).toContainText("Changed");
  await expect(item(page, "Pasta")).toHaveCount(0);
  await expect(item(page, "Two bottles of wine")).toContainText("Changed");
  await expect(box(page, "Two bottles of wine")).toBeChecked();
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
