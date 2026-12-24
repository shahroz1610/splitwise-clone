import type { Page } from "@playwright/test";
import { expect, holdNext, INTERCEPT, signInAs, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

const QUESTION = "Close this without saving? What you entered will be lost.";

/** Someone with a group open, and everything the page asked them. They say no until `answers.yes` is set. */
async function open(page: Page) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people: ["Ben"] });
  const answers = { asked: [] as string[], yes: false };
  page.on("dialog", (d) => {
    answers.asked.push(d.message());
    return answers.yes ? d.accept() : d.dismiss();
  });
  await signInAs(page, anna);
  return { group, answers, dialog: page.getByRole("dialog") };
}

const waysToClose: [string, (page: Page) => Promise<void>][] = [
  ["Escape", (page) => page.keyboard.press("Escape")],
  ["the backdrop", (page) => page.mouse.click(5, 5)],
  ["the close button", (page) => page.getByRole("dialog").getByRole("button", { name: "Close" }).click()],
  ["Cancel", (page) => page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click()],
];

test("closing a form with something unsaved in it asks first", async ({ page }) => {
  const { group, answers, dialog } = await open(page);
  await page.goto(`/groups/${group.id}`);
  const add = page.getByRole("button", { name: "Add expense" }).first();
  for (const [name, close] of waysToClose) {
    await add.click();
    await dialog.getByRole("button", { name: "By item" }).click();
    await dialog.getByLabel("Item 1 name", { exact: true }).fill("Soup");
    // Also while another split is chosen.
    await dialog.getByRole("button", { name: "Equally" }).click();
    Object.assign(answers, { asked: [], yes: false });
    await close(page);
    await expect.poll(() => answers.asked, name).toEqual([QUESTION]);
    await dialog.getByRole("button", { name: "By item" }).click();
    await expect(dialog.getByLabel("Item 1 name", { exact: true })).toHaveValue("Soup");
    answers.yes = true;
    await close(page);
    await expect(dialog).toBeHidden();
    expect(answers.asked, name).toEqual([QUESTION, QUESTION]);
  }
});

test("each kind of change counts, and changing it back doesn't", async ({ page }) => {
  const { group, answers, dialog } = await open(page);
  const { Anna, Ben } = group.people;
  await group.addItemized({ paidBy: Anna, items: [["Soup", 1000, [Anna, Ben]]] });
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: /Dinner/ }).click();
  await dialog.getByRole("button", { name: "Edit" }).click();
  const press = (name: string) => () => dialog.getByRole("button", { name, exact: true }).click();
  const fill = (label: string, text: string) => () => dialog.getByLabel(label, { exact: true }).fill(text);
  let questions = 0;
  for (const [change, back] of [
    [fill("Description", "Lunch"), fill("Description", "Dinner")],
    [() => dialog.getByLabel("Notes").fill("Half"), () => dialog.getByLabel("Notes").fill("")],
    [fill("Item 1 amount", "12"), fill("Item 1 amount", "10.00")],
    [press("Ben"), press("Ben")],
    [fill("Tip", "1"), fill("Tip", "")],
    [press("Exact"), press("By item")],
    [() => dialog.getByLabel("Paid by").selectOption("Ben"), () => dialog.getByLabel("Paid by").selectOption("Anna (you)")],
  ]) {
    await change();
    await page.keyboard.press("Escape");
    await expect.poll(() => answers.asked.length).toBe(++questions);
    await back();
  }
  // An empty item at the end isn't one.
  await press("Add item")();
  await expect(dialog.getByLabel("Item 2 name", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(answers.asked).toHaveLength(questions);
});

test("nothing is asked if nothing was changed, or after saving", async ({ page }) => {
  const { group, answers, dialog } = await open(page);
  await page.goto(`/groups/${group.id}`);
  const add = page.getByRole("button", { name: "Add expense" }).first();
  for (const [, close] of waysToClose) {
    await add.click();
    await expect(dialog).toBeVisible();
    await close(page);
    await expect(dialog).toBeHidden();
  }
  await add.click();
  await dialog.getByLabel("Description").fill("Lamp");
  await dialog.getByLabel("Amount (EUR)").fill("20");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: /Lamp/ }).click();
  await dialog.getByRole("button", { name: "Edit" }).click();
  await expect(dialog.getByLabel("Description")).toHaveValue("Lamp");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(answers.asked).toEqual([]);
});

test.describe("while it's being saved", () => {
  test.use(INTERCEPT);

  test("closing it doesn't ask, because it's saved anyway", async ({ page }) => {
    const { group, answers, dialog } = await open(page);
    await page.goto(`/groups/${group.id}`);
    await page.getByRole("button", { name: "Add expense" }).first().click();
    await dialog.getByLabel("Description").fill("Lamp");
    await dialog.getByLabel("Amount (EUR)").fill("20");
    const letGo = await holdNext(page, "POST", "/expenses");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("button", { name: "Saving…" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await letGo();
    await expect(page.getByRole("button", { name: /Lamp/ })).toBeVisible();
    expect(answers.asked).toEqual([]);
  });
});
