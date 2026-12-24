import type { Locator, Page } from "@playwright/test";
import { expect, signInAs, test } from "../support/browser";
import { expense, type Group, newGroup, newUser } from "../support/fixtures";

// What a form does when someone else removes what's chosen in it: what it shows has to be what it saves.

async function flat(page: Page, people = ["Ben", "Cleo", "Dan"]) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people });
  await signInAs(page, anna);
  return { anna, group };
}

const archive = (group: Group, id: string) => group.owner.must("PATCH", group.path(`/members/${id}`), { archived: true });

/** Load the group again, as when coming back to the window, until it has this many people. */
async function refreshed(page: Page, people: number) {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText(`${people} ${people === 1 ? "person" : "people"}`, { exact: true })).toBeVisible();
}

const expectShown = (select: Locator, text: string) => expect(select.locator("option:checked")).toHaveText(text);

test("both people of a new payment", async ({ page }) => {
  // The button for a blank payment is only there on wide screens.
  await page.setViewportSize({ width: 1280, height: 900 });
  const { group } = await flat(page);
  const { Ben, Cleo } = group.people;
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Settle up" }).click();
  const form = page.getByRole("dialog", { name: "Settle up" });
  await form.getByLabel("Who paid").selectOption(Ben);
  await form.getByLabel("Paid to").selectOption(Cleo);
  await archive(group, Ben);
  await archive(group, Cleo);
  await refreshed(page, 2);

  await expectShown(form.getByLabel("Who paid"), "Ben (former member)");
  await expectShown(form.getByLabel("Paid to"), "Cleo (former member)");
  await form.getByLabel(/^Amount/).fill("5");
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).payments).toMatchObject([{ from_member: Ben, to_member: Cleo, amount_cents: 500 }]);
});

test("the person of a prefilled payment", async ({ page }) => {
  const { group } = await flat(page);
  const { Anna, Ben } = group.people;
  await group.addExpense({ paidBy: Anna, among: [Ben], cents: 700 });
  await page.goto(`/groups/${group.id}#balances`);
  await page.getByRole("button", { name: "Settle", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Settle up" });
  // Someone else settles it first, and archives Ben.
  await group.addPayment(Ben, Anna, 700);
  await archive(group, Ben);
  await refreshed(page, 3);

  await expectShown(form.getByLabel("Who paid"), "Ben (former member)");
  await expectShown(form.getByLabel("Paid to"), "Anna (you)");
  await form.getByLabel("Note (optional)").fill("Again");
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).payments.find((p) => p.note === "Again")).toMatchObject({ from_member: Ben, to_member: Anna, amount_cents: 700 });
});

test("both people of a payment that's being edited", async ({ page }) => {
  const { group } = await flat(page);
  const { Ben, Cleo } = group.people;
  await group.addPayment(Cleo, Ben, 500);
  const id = await group.addPayment(Ben, Cleo, 500);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Edit payment" }).first().click();
  const form = page.getByRole("dialog", { name: "Edit payment" });
  await expectShown(form.getByLabel("Who paid"), "Ben");
  await archive(group, Ben);
  await archive(group, Cleo);
  await refreshed(page, 2);

  await expectShown(form.getByLabel("Who paid"), "Ben (former member)");
  await expectShown(form.getByLabel("Paid to"), "Cleo (former member)");
  await form.getByLabel(/^Amount/).fill("6");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).payments.find((p) => p.id === id)).toMatchObject({ from_member: Ben, to_member: Cleo, amount_cents: 600 });
});

test("someone deleted altogether can't be in a payment until another person is chosen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { anna, group } = await flat(page);
  const { Anna, Ben, Dan } = group.people;
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Settle up" }).click();
  const form = page.getByRole("dialog", { name: "Settle up" });
  await form.getByLabel("Paid to").selectOption(Dan);
  await form.getByLabel(/^Amount/).fill("5");
  await anna.must("DELETE", group.path(`/members/${Dan}`));
  await refreshed(page, 3);

  await expectShown(form.getByLabel("Paid to"), "Dan (former member)");
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(form.getByText("One of the selected people no longer exists.")).toBeVisible();
  expect((await group.state()).payments).toEqual([]);
  await form.getByLabel("Paid to").selectOption(Ben);
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).payments).toMatchObject([{ from_member: Anna, to_member: Ben }]);
});

test("alone in a group, a payment asks for someone else", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { group } = await flat(page, []);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Settle up" }).click();
  const form = page.getByRole("dialog", { name: "Settle up" });
  await expectShown(form.getByLabel("Paid to"), "Anna (you)");
  await form.getByLabel(/^Amount/).fill("5");
  await form.getByRole("button", { name: "Record payment" }).click();
  await expect(form.getByText("Choose two different people.")).toBeVisible();
});

test("the payer of an expense, even one who joined after the form was opened", async ({ page }) => {
  const { anna, group } = await flat(page, ["Ben"]);
  const { Anna } = group.people;
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  const { id: Eve } = await anna.must("POST", group.path("/members"), { name: "Eve" });
  await refreshed(page, 3);
  await form.getByLabel("Paid by").selectOption(Eve);
  await archive(group, Eve);
  await refreshed(page, 2);

  await expectShown(form.getByLabel("Paid by"), "Eve (former member)");
  await form.getByLabel("Description").fill("Taxi");
  await form.getByLabel("Amount (EUR)").fill("10");
  await form.getByRole("button", { name: "Ben" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  const [saved] = (await group.state()).expenses;
  expect(saved.payers).toEqual([{ member_id: Eve, paid_cents: 1000 }]);
  expect(saved.splits.map((s) => s.member_id)).toEqual([Anna]);
});

test("someone deleted before the form is opened, even though the expense on screen still has them", async ({ page }) => {
  const { anna, group } = await flat(page);
  const { Anna, Ben, Dan } = group.people;
  const id = await group.addExpense({ paidBy: Dan, among: [Anna, Dan], description: "Lamp" });
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: /Lamp/ }).click();
  // Someone else takes Dan off the expense, and then out of the group.
  await anna.must("PUT", group.path(`/expenses/${id}`), expense({ paidBy: Anna, among: [Anna], description: "Lamp" }));
  await anna.must("DELETE", group.path(`/members/${Dan}`));
  await refreshed(page, 3);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit expense" });

  await expectShown(form.getByLabel("Paid by"), "Deleted person (former member)");
  await expect(form.getByRole("button", { name: "Deleted person", pressed: true })).toBeVisible();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("One of the selected people no longer exists.")).toBeVisible();
  await form.getByLabel("Paid by").selectOption(Ben);
  await form.getByRole("button", { name: "Deleted person" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  const [saved] = (await group.state()).expenses;
  expect([saved.payers, saved.splits].map((list) => list.map((x) => x.member_id))).toEqual([[Ben], [Anna]]);
});

test("someone renamed and then archived has their new name", async ({ page }) => {
  const { anna, group } = await flat(page);
  const { Ben } = group.people;
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Paid by").selectOption(Ben);
  await anna.must("PATCH", group.path(`/members/${Ben}`), { name: "Benedict" });
  await archive(group, Ben);
  await refreshed(page, 3);
  await expectShown(form.getByLabel("Paid by"), "Benedict (former member)");
});

test("the category of an expense", async ({ page }) => {
  const { anna, group } = await flat(page);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill("Taxi");
  await form.getByLabel("Amount (EUR)").fill("10");
  await form.getByLabel("Category").selectOption("Transport");
  await anna.must("DELETE", group.path("/categories/transport"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expectShown(form.getByLabel("Category"), "General");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  expect((await group.state()).expenses[0].category).toBe("general");
});

test("someone in a default split that's being set", async ({ page }) => {
  const { group } = await flat(page, ["Ben", "Cleo"]);
  const { Anna, Ben } = group.people;
  await page.goto(`/groups/${group.id}#settings`);
  await page.getByRole("button", { name: "Set a default" }).click();
  await page.getByRole("button", { name: "Shares" }).click();
  await archive(group, group.people.Cleo);
  await refreshed(page, 2);
  await expect(page.getByText("Cleo (former member)")).toBeVisible();
  await page.getByRole("button", { name: "Save default" }).click();
  await expect(page.getByText("Cleo is no longer in the group.")).toBeVisible();
  expect((await group.state()).default_split).toBeNull();
  await page.getByLabel("Cleo shares").fill("");
  await page.getByRole("button", { name: "Save default" }).click();
  await expect(page.getByText("Anna 1 share, Ben 1 share")).toBeVisible();
  expect((await group.state()).default_split!.entries.map((e) => e.member_id)).toEqual([Anna, Ben]);
});

test("the person the expenses are filtered by", async ({ page }) => {
  const { anna, group } = await flat(page);
  const { Anna, Dan } = group.people;
  await group.addExpense({ paidBy: Anna, among: [Anna], description: "Lamp" });
  await page.goto(`/groups/${group.id}`);
  await page.getByLabel("Filter by person").selectOption(Dan);
  await expect(page.getByText("Nothing matches those filters.")).toBeVisible();
  await anna.must("DELETE", group.path(`/members/${Dan}`));
  await refreshed(page, 3);
  await expectShown(page.getByLabel("Filter by person"), "Everyone");
  await expect(page.getByRole("button", { name: /Lamp/ })).toBeVisible();
});
