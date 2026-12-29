import type { Page } from "@playwright/test";
import { receiptImage } from "../../scripts/receipt-image";
import { expect, INTERCEPT, openMore, openSplit, signInAs, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

const QUESTION = "Close this without saving? What you entered will be lost.";
const SAVING = "This is still being saved. Close it anyway? If that fails, what you entered will be lost.";
const ADDING = "Photos are still being added. Close this anyway? Any that can't be added will be lost.";
const LEFT = "Close this without adding the photos? The expense is saved, but they will be lost.";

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
  ["the close button", (page) => page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click()],
  ["Cancel", (page) => page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click()],
];

test("closing a form with something unsaved in it asks first", async ({ page }) => {
  const { group, answers, dialog } = await open(page);
  await page.goto(`/groups/${group.id}`);
  const add = page.getByRole("button", { name: "Add expense" }).first();
  for (const [name, close] of waysToClose) {
    await add.click();
    await openSplit(dialog);
    await dialog.getByRole("button", { name: "By item" }).click();
    await dialog.getByLabel("Item 1 name", { exact: true }).fill("Soup");
    // Also while another split is chosen.
    await dialog.getByRole("button", { name: "Equally", exact: true }).click();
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
  await openMore(dialog);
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

test("amounts typed before choosing another split or a single payer count, blank ones don't", async ({ page }) => {
  const { group, answers, dialog } = await open(page);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await openSplit(dialog);
  const split = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  const payer = (name: string) => dialog.getByLabel("Paid by").selectOption(name);
  /** The same as in a new form, as far as it shows. */
  const back = async () => {
    await split("Equally");
    await payer("Anna (you)");
    await page.keyboard.press("Escape");
  };
  let questions = 0;
  for (const [name, field, text] of [
    ["Percent", "Ben percent", "40"],
    ["Exact", "Ben exact", "7"],
    ["Shares", "Ben shares", "2"],
  ]) {
    await split(name);
    const before = await dialog.getByLabel(field).inputValue();
    await dialog.getByLabel(field).fill(text);
    await back();
    await expect.poll(() => answers.asked, name).toEqual(Array(++questions).fill(QUESTION));
    await split(name);
    await expect(dialog.getByLabel(field)).toHaveValue(text);
    await dialog.getByLabel(field).fill(before);
  }
  await payer("Several people…");
  await dialog.getByLabel("Ben paid").fill("5");
  await back();
  await expect.poll(() => answers.asked).toHaveLength(++questions);
  await payer("Several people…");
  await dialog.getByLabel("Ben paid").fill(" ");
  await back();
  await expect(dialog).toBeHidden();
  expect(answers.asked).toHaveLength(questions);
});

test("reloading the page asks too, but only if there's something to lose", async ({ page }) => {
  const { group, answers, dialog } = await open(page);
  await page.goto(`/groups/${group.id}`);
  const kinds: string[] = [];
  page.on("dialog", (d) => kinds.push(d.type()));
  const add = page.getByRole("button", { name: "Add expense" }).first();
  await add.click();
  await dialog.getByLabel("Description").fill("Lamp");
  await page.evaluate(() => setTimeout(() => location.reload()));
  await expect.poll(() => kinds).toEqual(["beforeunload"]);
  await expect(dialog.getByLabel("Description")).toHaveValue("Lamp");

  await dialog.getByLabel("Description").fill("");
  await page.reload();
  await expect(dialog).toBeHidden();
  await add.click();
  await dialog.getByLabel("Description").fill("Lamp");
  answers.yes = true;
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(add).toBeVisible();
  expect(kinds).toEqual(["beforeunload", "confirm"]);
});

test.describe("while it's being saved", () => {
  test.use(INTERCEPT);

  /** Fill in a new expense and save it, without an answer until `finish` is called: the real one, or that it failed. */
  async function saveSlowly(page: Page, photo = false) {
    const opened = await open(page);
    const { group, dialog } = opened;
    await page.goto(`/groups/${group.id}`);
    await page.getByRole("button", { name: "Add expense" }).first().click();
    await dialog.getByLabel("Description").fill("Lamp");
    await dialog.getByLabel("Amount (EUR)").fill("20");
    if (photo) {
      await dialog.getByLabel("Choose photos").setInputFiles({ name: "receipt.png", mimeType: "image/png", buffer: Buffer.from(receiptImage()) });
      await expect(dialog.getByRole("img", { name: "New photo 1" })).toBeVisible();
    }
    let finish: (how: "done" | "failed") => void = () => {};
    const finished = new Promise<string>((resolve) => (finish = resolve));
    await page.route(photo ? "**/photos/*" : "**/expenses", async (route) => {
      if ((await finished) === "failed") await route.fulfill({ status: 500, json: { error: "The database is away." } });
      else await route.continue();
    });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Saving…" })).toBeVisible();
    return { ...opened, finish, saved: async () => (await group.state()).expenses.map((e) => e.description) };
  }

  test("closing it asks, and if it fails after that everything is still there", async ({ page }) => {
    const { answers, dialog, finish, saved } = await saveSlowly(page);
    for (const [i, [, close]] of waysToClose.entries()) {
      await close(page);
      await expect.poll(() => answers.asked).toEqual(Array(i + 1).fill(SAVING));
    }
    finish("failed");
    await expect(dialog.getByText("The database is away.")).toBeVisible();
    await expect(dialog.getByLabel("Description")).toHaveValue("Lamp");
    await expect(dialog.getByLabel("Amount (EUR)")).toHaveValue("20");
    await page.unroute("**/expenses");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await saved()).toEqual(["Lamp"]);
  });

  test("closing it anyway leaves alone what's opened after that", async ({ page }) => {
    const { answers, dialog, finish, saved } = await saveSlowly(page);
    answers.yes = true;
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(answers.asked).toEqual([SAVING]);
    await page.getByRole("button", { name: "Add expense" }).first().click();
    await dialog.getByLabel("Description").fill("Next");
    finish("done");
    await expect(page.getByRole("button", { name: /Lamp/, includeHidden: true })).toBeVisible();
    await expect(dialog.getByLabel("Description")).toHaveValue("Next");
    expect(await saved()).toEqual(["Lamp"]);
  });

  for (const yes of [true, false])
    test(`it can be saved while the question is open, and the answer is ${yes ? "yes" : "no"}`, async ({ page }) => {
      const { dialog, finish, saved, answers } = await saveSlowly(page);
      page.removeAllListeners("dialog");
      page.once("dialog", async (d) => {
        answers.asked.push(d.message());
        finish("done");
        await expect.poll(saved).toEqual(["Lamp"]);
        await (yes ? d.accept() : d.dismiss());
      });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      expect(answers.asked).toEqual([SAVING]);
      await expect(page.getByRole("button", { name: /Lamp/ })).toHaveCount(1);
      expect(await saved()).toEqual(["Lamp"]);
    });

  test("photos that are still being added, or couldn't be, aren't lost without asking", async ({ page }) => {
    const { answers, dialog, finish, saved } = await saveSlowly(page, true);
    await expect.poll(saved).toEqual(["Lamp"]);
    await page.keyboard.press("Escape");
    await expect.poll(() => answers.asked).toEqual([ADDING]);
    finish("failed");
    await expect(dialog.getByText("“Lamp” is saved, but not all of its photos are.")).toBeVisible();
    for (const [i, [, close]] of waysToClose.slice(0, 3).entries()) {
      await close(page);
      await expect.poll(() => answers.asked).toEqual([ADDING, ...Array(i + 1).fill(LEFT)]);
      await expect(dialog.getByRole("img", { name: "New photo 1" })).toBeVisible();
    }
    // That says what it does.
    await dialog.getByRole("button", { name: "Leave out" }).click();
    await expect(dialog).toBeHidden();
    expect(answers.asked).toHaveLength(4);
  });
});
