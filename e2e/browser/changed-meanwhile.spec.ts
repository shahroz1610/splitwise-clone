import type { Page } from "@playwright/test";
import { editPayment, openMore, openTab, signInAs, twoFrames } from "../support/browser";
import { expect, test, untilKept } from "../support/connection";
import { expense, newGroup, newUser, payment, schedule } from "../support/fixtures";

// Someone else changes what's open here, also while this only shows a copy: it isn't replaced without saying so, and what was typed stays.

async function flat(page: Page) {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben", "Cleo"] });
  await group.join(ben, "Ben");
  await signInAs(page, anna);
  const { Anna, Ben } = group.people;
  const id = await group.addExpense({ paidBy: Anna, among: [Anna, Ben], cents: 1000 });
  return { anna, ben, group, Anna, Ben, id, dinner: (cents: number) => expense({ paidBy: Anna, among: [Anna, Ben], cents }) };
}
const dialog = (page: Page) => page.getByRole("dialog");
const row = (page: Page) => page.getByRole("main").getByRole("button", { name: /Dinner/ });
const note = (page: Page) => page.getByRole("status").filter({ hasText: "This is from" });
const save = (page: Page) => dialog(page).getByRole("button", { name: "Save", exact: true }).click();
const focus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));

test("details that were opened from a copy go on with what's new, and are changed from there", async ({ page, connection, context }) => {
  const { ben, group, id, dinner } = await flat(page);
  const state = group.path("/state");
  await page.goto(`/groups/${group.id}`);
  await expect(row(page)).toBeVisible();
  await untilKept(page, state);
  await connection.cut(context);
  await page.reload();
  await expect(note(page)).toBeVisible();
  await row(page).click();
  await expect(dialog(page)).toContainText("€10.00");
  await ben.must("PUT", group.path(`/expenses/${id}`), dinner(5000));
  await connection.restore(context);
  await expect(dialog(page)).toContainText("€50.00");
  await expect(dialog(page)).not.toContainText("€10.00");

  await dialog(page).getByRole("button", { name: "Edit" }).click();
  await expect(dialog(page).getByLabel("Amount (EUR)")).toHaveValue("50.00");
  await openMore(dialog(page));
  await dialog(page).getByLabel("Notes (optional)").fill("With tip");
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect((await group.state()).expenses).toMatchObject([{ amount_cents: 5000, notes: "With tip" }]);
});

test("a form that was opened from a copy, because the answer took long, says what's new before replacing it", async ({ page, connection }) => {
  const { ben, group, id, dinner } = await flat(page);
  const state = group.path("/state");
  await page.goto(`/groups/${group.id}`);
  await expect(row(page)).toBeVisible();
  await untilKept(page, state);
  await ben.must("PUT", group.path(`/expenses/${id}`), dinner(5000));
  connection.happens = (_, path) => (path === state ? "hangs" : null);
  await page.reload();
  await expect(note(page)).toContainText("Still loading");
  await row(page).click();
  await dialog(page).getByRole("button", { name: "Edit" }).click();
  await expect(dialog(page).getByLabel("Amount (EUR)")).toHaveValue("10.00");
  await openMore(dialog(page));
  await dialog(page).getByLabel("Notes (optional)").fill("With tip");
  connection.happens = () => null;
  await save(page);

  // In sight, because the next tap on Save replaces it.
  await expect(dialog(page).getByText("Now it's “Dinner” — €50.00. Save again to replace that")).toBeInViewport({ ratio: 0.95 });
  await expect(dialog(page).getByLabel("Notes (optional)")).toHaveValue("With tip");
  expect((await group.state()).expenses).toMatchObject([{ amount_cents: 5000, notes: null }]);
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect((await group.state()).expenses).toMatchObject([{ amount_cents: 1000, notes: "With tip" }]);
});

test("details of one that's deleted meanwhile say so, and offer nothing that can't work", async ({ page }) => {
  const { ben, group, id } = await flat(page);
  await page.goto(`/groups/${group.id}`);
  await row(page).click();
  await ben.must("DELETE", group.path(`/expenses/${id}`));
  await focus(page);
  await expect(dialog(page)).toContainText("This was deleted in the meantime.");
  for (const name of ["Edit", "Delete"]) await expect(dialog(page).getByRole("button", { name })).toBeDisabled();
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test("a payment that someone else changed isn't replaced before saying so", async ({ page }) => {
  const { ben, group, Anna, Ben } = await flat(page);
  const id = await group.addPayment(Ben, Anna, 100);
  await page.goto(`/groups/${group.id}`);
  await editPayment(page, "Ben paid you");
  await dialog(page).getByLabel("Note (optional)").fill("Cash");
  await ben.must("PATCH", group.path(`/payments/${id}`), payment(Ben, Anna, 300));
  await save(page);
  await expect(dialog(page).getByText("Now it's Ben → Anna €3.00.")).toBeInViewport({ ratio: 0.95 });
  await expect(dialog(page).getByLabel("Note (optional)")).toHaveValue("Cash");
  expect((await group.state()).payments).toMatchObject([{ amount_cents: 300, note: null }]);
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect((await group.state()).payments).toMatchObject([{ amount_cents: 100, note: "Cash" }]);
});

test("nor is a repeating expense, also if it was moved to another day", async ({ page }) => {
  const { ben, group, Anna, Ben } = await flat(page);
  const id = await group.addSchedule({ paidBy: Anna, among: [Ben], cents: 700, date: "2027-01-10" });
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: /^Repeating expenses/ }).click();
  await page.getByRole("button", { name: "Edit repeating Rent" }).click();
  await expect(dialog(page).getByLabel("Amount (EUR)")).toHaveValue("7.00");
  await dialog(page).getByLabel("Notes (optional)").fill("Flat");
  await ben.must("PUT", group.path(`/schedules/${id}`), schedule({ paidBy: Anna, among: [Ben], cents: 800, date: "2027-02-20" }));
  await save(page);
  await expect(dialog(page).getByText("Now it's “Rent” — €8.00.")).toBeInViewport({ ratio: 0.95 });
  expect((await group.state()).schedules).toMatchObject([{ amount_cents: 800, next_date: "2027-02-20", notes: null }]);
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect((await group.state()).schedules).toMatchObject([{ amount_cents: 700, next_date: "2027-01-10", notes: "Flat" }]);
});

test("nor a default split, and of a category only what's changed here changes", async ({ page }) => {
  const { ben, group, Anna, Ben } = await flat(page);
  await page.goto(`/groups/${group.id}#settings`);
  await page.getByRole("button", { name: "Set a default" }).click();
  await page.getByRole("button", { name: "Percent", exact: true }).click();
  await page.getByLabel("Anna percent").fill("60");
  await page.getByLabel("Ben percent").fill("40");
  const entries = [Anna, Ben].map((member_id, i) => ({ member_id, value: i ? 80 : 20 }));
  await ben.must("PATCH", group.path("/settings"), { default_split: { split_type: "percent", entries } });
  await page.getByRole("button", { name: "Save default" }).click();
  await expect(page.getByText("Now it's Anna 20%, Ben 80%.")).toBeVisible();
  await expect(page.getByLabel("Anna percent")).toHaveValue("60");
  await page.getByRole("button", { name: "Save default" }).click();
  await expect(page.getByText("Anna 60%, Ben 40%")).toBeVisible();

  await openTab(page, "Categories");
  await page.getByRole("button", { name: /^Edit Food/ }).click();
  const { label, icon } = (await group.state()).categories.find((c) => c.id === "food")!;
  await ben.must("PATCH", group.path("/categories/food"), { label: "Eating" });
  await page.getByRole("group", { name: "Colour" }).getByRole("button").last().click();
  await page.getByRole("button", { name: "Save category" }).click();
  await expect(page.getByText("Eating", { exact: true })).toBeVisible();
  const after = (await group.state()).categories.find((c) => c.id === "food")!;
  expect(label).not.toBe("Eating");
  expect(after).toMatchObject({ label: "Eating", icon });
});

const percent = (Anna: string, Ben: string, value: number) => ({
  default_split: { split_type: "percent", entries: [Anna, Ben].map((member_id, i) => ({ member_id, value: i ? 100 - value : value })) },
});
const card = (page: Page) => page.getByText("Default split", { exact: true }).locator("xpath=ancestor::div[2]");
async function setSplit(page: Page, button: string, value: number) {
  await card(page).getByRole("button", { name: button }).click();
  await card(page).getByRole("button", { name: "Percent", exact: true }).click();
  await card(page).getByLabel("Anna percent").fill(String(value));
  await card(page)
    .getByLabel("Ben percent")
    .fill(String(100 - value));
  await card(page).getByRole("button", { name: "Save default" }).click();
  await expect(card(page).getByText(`Anna ${value}%, Ben ${100 - value}%`, { exact: true })).toBeVisible();
}

test("one's own default split can be changed again without leaving the tab", async ({ page }) => {
  const { group } = await flat(page);
  await page.goto(`/groups/${group.id}#settings`);
  await setSplit(page, "Set a default", 60);
  await setSplit(page, "Change", 70);
  await setSplit(page, "Change", 80);
  await card(page).getByRole("button", { name: "Clear" }).click();
  await expect(card(page).getByText("Equally between everyone")).toBeVisible();
});

test("the default split that's on the card can be cleared, also if someone else set it since, and another one only after saying so", async ({ page }) => {
  const { ben, group, Anna, Ben } = await flat(page);
  await page.goto(`/groups/${group.id}#settings`);
  await expect(card(page).getByText("Equally between everyone")).toBeVisible();
  await ben.must("PATCH", group.path("/settings"), percent(Anna, Ben, 20));
  await focus(page);
  await expect(card(page).getByText("Anna 20%, Ben 80%", { exact: true })).toBeVisible();
  await card(page).getByRole("button", { name: "Clear" }).click();
  await expect(card(page).getByText("Equally between everyone")).toBeVisible();

  await setSplit(page, "Set a default", 60);
  await ben.must("PATCH", group.path("/settings"), percent(Anna, Ben, 30));
  await card(page).getByRole("button", { name: "Clear" }).click();
  await expect(card(page).getByText("Now it's Anna 30%, Ben 70%. Clear it again to do that anyway.")).toBeVisible();
  expect((await group.state()).default_split).toMatchObject(percent(Anna, Ben, 30).default_split);
  await card(page).getByRole("button", { name: "Clear" }).click();
  await expect(card(page).getByText("Equally between everyone")).toBeVisible();
  expect((await group.state()).default_split).toBeNull();
});

test("what was said about a default split goes once it isn't true any more, or it was cancelled", async ({ page }) => {
  const { ben, group, Anna, Ben } = await flat(page);
  const theirs = (value: number) => ben.must("PATCH", group.path("/settings"), percent(Anna, Ben, value));
  await page.goto(`/groups/${group.id}#settings`);
  await setSplit(page, "Set a default", 60);
  await theirs(20);
  await card(page).getByRole("button", { name: "Clear" }).click();
  const again = card(page).getByText("Clear it again to do that anyway.");
  await expect(again).toBeVisible();
  // Loading the same once more doesn't take it away.
  const loaded = page.waitForResponse((r) => r.url().endsWith("/state"));
  await focus(page);
  await (await loaded).finished();
  await twoFrames(page);
  await expect(again).toBeVisible();
  await theirs(30);
  await focus(page);
  await expect(card(page).getByText("Anna 30%, Ben 70%", { exact: true })).toBeVisible();
  await expect(again).toHaveCount(0);

  await card(page).getByRole("button", { name: "Change" }).click();
  await theirs(40);
  await card(page).getByRole("button", { name: "Save default" }).click();
  await expect(card(page).getByText("Now it's Anna 40%, Ben 60%. Save again")).toBeVisible();
  await card(page).getByRole("button", { name: "Cancel" }).click();
  await expect(card(page).getByText("Anna 40%, Ben 60%", { exact: true })).toBeVisible();
  await expect(card(page).getByText("Save again")).toHaveCount(0);

  // Someone else did the same, which isn't on the card yet.
  await ben.must("PATCH", group.path("/settings"), { default_split: null });
  await card(page).getByRole("button", { name: "Clear" }).click();
  await expect(card(page).getByText("Equally between everyone", { exact: true })).toBeVisible();
  await expect(card(page).getByText("Now it's")).toHaveCount(0);
});

test("a default split that was first shown from a copy is changed and cleared from what's new", async ({ page, connection, context }) => {
  const { ben, group, Anna, Ben } = await flat(page);
  await ben.must("PATCH", group.path("/settings"), percent(Anna, Ben, 10));
  await page.goto(`/groups/${group.id}#settings`);
  await expect(page.getByText("Anna 10%, Ben 90%")).toBeVisible();
  await untilKept(page, group.path("/state"));
  await connection.cut(context);
  await page.reload();
  await expect(note(page)).toBeVisible();
  await expect(page.getByText("Anna 10%, Ben 90%")).toBeVisible();
  await ben.must("PATCH", group.path("/settings"), percent(Anna, Ben, 20));
  await connection.restore(context);
  await expect(page.getByText("Anna 20%, Ben 80%")).toBeVisible();
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByText("Equally between everyone", { exact: true })).toBeVisible();
  expect((await group.state()).default_split).toBeNull();
});

test("a change whose answer got lost may be saved, and trying again says that without blaming anyone", async ({ page, connection }) => {
  const { group } = await flat(page);
  await page.goto(`/groups/${group.id}`);
  await row(page).click();
  await dialog(page).getByRole("button", { name: "Edit" }).click();
  await openMore(dialog(page));
  await dialog(page).getByLabel("Notes (optional)").fill("With tip");
  connection.happens = (method) => (method === "PUT" ? "lost" : null);
  await save(page);
  await expect(dialog(page).getByText("There was no answer, so this may be saved or not. Try again once you're online.")).toBeVisible();
  expect((await group.state()).expenses).toMatchObject([{ notes: "With tip" }]);
  connection.happens = () => null;
  await save(page);
  await expect(dialog(page).getByText("This was changed after you opened it. Now it's “Dinner” — €10.00, the same as here, but other things")).toBeInViewport({ ratio: 0.95 });
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect((await group.state()).expenses).toMatchObject([{ amount_cents: 1000, notes: "With tip" }]);
});
