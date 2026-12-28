import { expect, expectTab, openTab, signInAs, stat, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

test("Back and Forward move between tabs", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat" });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await expectTab(page, "Expenses");
  await openTab(page, "Balances");
  await openTab(page, "People");
  await page.getByRole("button", { name: "invite link in Settings" }).click();
  await expectTab(page, "Settings");

  for (const tab of ["People", "Balances", "Expenses"]) {
    await page.goBack();
    await expectTab(page, tab);
  }
  await page.goForward();
  await expectTab(page, "Balances");
  await expect(page).toHaveURL(/#balances$/);
  await expect(page.getByText("Who owes whom")).toBeVisible();
  // A link to a tab opens it.
  await page.reload();
  await expectTab(page, "Balances");
});

test("Back from the group list returns to the group and its tab", async ({ page }) => {
  const anna = await newUser("Anna");
  const [flat, trip] = [await newGroup(anna, { name: "Flat" }), await newGroup(anna, { name: "Trip" })];
  await signInAs(page, anna);
  await page.goto("/");
  const list = page.getByRole("heading", { name: "Your groups" });
  await page.getByRole("link", { name: /Flat/ }).click();
  await expect(page.getByRole("heading", { name: "Flat" })).toBeVisible();
  await openTab(page, "People");
  await page.getByRole("link", { name: "Back to your groups" }).click();
  await expect(list).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(`/groups/${flat.id}#people`);
  await expect(page.getByRole("heading", { name: "Flat" })).toBeVisible();
  await expect(list).toBeHidden();
  await expectTab(page, "People");

  await page.goForward();
  await expect(page).toHaveURL("/");
  await expect(list).toBeVisible();
  await page.getByRole("link", { name: /Trip/ }).click();
  await expect(page).toHaveURL(`/groups/${trip.id}`);
  await expect(page.getByRole("heading", { name: "Trip" })).toBeVisible();
});

test("the group list shows new balances after coming back", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
  await signInAs(page, anna);
  await page.goto("/");
  const row = page.getByRole("link", { name: /Flat/ });
  await expect(row).toContainText("Settled up");
  await row.click();
  await expect(stat(page, "Your balance")).toHaveText("Settled up");
  await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], cents: 750 });
  await page.getByRole("link", { name: "Back to your groups" }).click();
  await expect(row).toContainText("you are owed€7.50");
});

test("someone else's group looks like one that doesn't exist", async ({ page }) => {
  const [mallory, olivia] = await Promise.all([newUser("Mallory"), newUser("Olivia")]);
  const group = await newGroup(olivia, { name: "SecretHouse" });
  await signInAs(page, mallory);
  const shown: string[] = [];
  for (const id of [group.id, "11111111-1111-4111-8111-111111111111"]) {
    await page.goto(`/groups/${id}`);
    await expect(page.getByText("Group not found")).toBeVisible();
    shown.push(await page.locator("body").innerText());
  }
  expect(shown[0]).toBe(shown[1]);
  expect(shown[0]).not.toContain("SecretHouse");
});
