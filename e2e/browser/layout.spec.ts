import { devices, type Locator, type Page } from "@playwright/test";
import {
  editPayment,
  expect,
  expectBalance,
  expectShare,
  expectTab,
  groupLink,
  openMore,
  openParts,
  openPerson,
  openSplit,
  openTab,
  partOf,
  settleUp,
  signInAs,
  test,
} from "../support/browser";
import { type Group, newGroup, newUser } from "../support/fixtures";

// The same group with little room, where what's opened covers it, and with a lot, where that's next to it.

const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1440, height: 900 };
const { isMobile, hasTouch } = devices["Desktop Chrome"];
const QUESTION = "Close this without saving? What you entered will be lost.";
const LOST = "Close this without recording? What you entered will be lost.";

/** Someone in a group with two expenses, and everything the page asked them. They say no until `answers.yes` is set. */
async function flat(page: Page, people = ["Ben", "Cleo", "Dan"]) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", currency: "EUR", people });
  await anna.must("PATCH", group.path("/settings"), { simplify_debts: false });
  await signInAs(page, anna);
  const answers = { asked: [] as string[], yes: false };
  page.on("dialog", (d) => {
    answers.asked.push(d.message());
    return answers.yes ? d.accept() : d.dismiss();
  });
  return { anna, group, answers };
}
/** Anna owes Ben 10 euros, Dan owes her 5, and Ben owes Cleo 20. */
async function debts(group: Group) {
  const { Anna, Ben, Cleo, Dan } = group.people;
  await group.addExpense({ paidBy: Cleo, among: [Ben], cents: 2000, description: "Boat" });
  await group.addExpense({ paidBy: Ben, among: [Anna], cents: 1000, description: "Lamp" });
  await group.addExpense({ paidBy: Anna, among: [Dan], cents: 500, description: "Taxi" });
}
const dialog = (page: Page) => page.getByRole("dialog");
const row = (page: Page, name: RegExp) => page.getByRole("main").getByRole("button", { name });
const says = (page: Page, message: string) => expect(page.getByRole("status").filter({ hasText: message })).toHaveText(message);
const hasFocus = (l: Locator) => l.evaluate((el) => el.contains(document.activeElement));

test.describe("at a computer", () => {
  test.use({ viewport: COMPUTER, isMobile, hasTouch });

  test("what's opened is next to the list, which can still be used, and something else takes its place", async ({ page }) => {
    const { group, answers } = await flat(page);
    await debts(group);
    await page.goto(`/groups/${group.id}`);
    await row(page, /Lamp/).click();
    const beside = page.getByRole("complementary", { name: "Details" }).getByRole("dialog", { name: "Expense details" });
    await expect(beside).toContainText("Lamp");
    await expect(row(page, /Lamp/)).toHaveAttribute("aria-current", "true");
    const [list, details] = [await row(page, /Lamp/).boundingBox(), await beside.boundingBox()];
    expect(details!.x).toBeGreaterThanOrEqual(list!.x + list!.width);
    expect(details!.x + details!.width).toBeLessThanOrEqual(COMPUTER.width);

    await row(page, /Taxi/).click();
    await expect(dialog(page)).toHaveCount(1);
    await expect(beside).toContainText("Taxi");
    await expect(beside).not.toContainText("Lamp");
    await expect(row(page, /Taxi/)).toHaveAttribute("aria-current", "true");
    await expect(row(page, /Lamp/)).not.toHaveAttribute("aria-current");
    await page.getByLabel("Search expenses").fill("boat");
    await expect(row(page, /Taxi/)).toHaveCount(0);
    await expect(beside).toContainText("Taxi");
    await page.getByLabel("Search expenses").fill("");
    // Going somewhere else in the group doesn't close it.
    await openTab(page, "Balances");
    await expect(beside).toContainText("Taxi");
    await beside.getByRole("button", { name: "Close" }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(answers.asked).toEqual([]);
  });

  test("opening something else asks once if that would lose what's typed", async ({ page }) => {
    const { anna, group, answers } = await flat(page);
    const trip = await newGroup(anna, { name: "Trip" });
    await debts(group);
    await page.goto(`/groups/${group.id}`);
    const add = async () => {
      await page.getByRole("button", { name: "Add expense" }).first().click();
      await dialog(page).getByLabel("Description").fill("Half typed");
    };
    const elsewhere = page.getByRole("navigation", { name: "Groups" }).getByRole("link", { name: /^Trip/ });
    for (const [leave, arrived] of [
      [() => row(page, /Lamp/).click(), () => expect(dialog(page)).toContainText("Expense details")],
      [() => page.getByRole("button", { name: "Settle up" }).click(), () => expect(page.getByRole("dialog", { name: "Settle up" })).toBeVisible()],
      [() => elsewhere.click(), () => expect(page).toHaveURL(`/groups/${trip.id}`)],
    ] as const) {
      await add();
      Object.assign(answers, { asked: [], yes: false });
      await leave();
      await expect.poll(() => answers.asked).toEqual([QUESTION]);
      await expect(dialog(page)).toHaveCount(1);
      await expect(dialog(page).getByLabel("Description")).toHaveValue("Half typed");
      await expect(page).toHaveURL(`/groups/${group.id}`);
      answers.yes = true;
      await leave();
      await arrived();
      await expect(page.getByLabel("Description")).toHaveCount(0);
      expect(answers.asked).toEqual([QUESTION, QUESTION]);
    }
    await expect(page.getByRole("heading", { name: "Trip", level: 1 })).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    // It isn't still open in the page they left either.
    await page.goBack();
    await expect(row(page, /Lamp/)).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    expect(answers.asked).toHaveLength(2);
  });

  test("what's typed stays when the window gets as small as a phone and large again", async ({ page }) => {
    const { group, answers } = await flat(page);
    await page.goto(`/groups/${group.id}`);
    await page.getByRole("button", { name: "Add expense" }).first().click();
    const form = dialog(page);
    await form.getByLabel("Description").fill("Lamp");
    await form.getByLabel("Amount (EUR)").fill("12 * 2");
    await openSplit(form);
    await form.getByRole("button", { name: "Exact", exact: true }).click();
    await form.getByLabel("Ben exact").fill("24");
    await openMore(form);
    await form.getByLabel("Notes (optional)").fill("For the hall");
    for (const size of [PHONE, COMPUTER, PHONE]) {
      await page.setViewportSize(size);
      await expect(page.getByRole("navigation", { name: "Primary", includeHidden: true })).toBeVisible({ visible: size === PHONE });
      await expect(form).toHaveCount(1);
      await expect(form.getByLabel("Description")).toHaveValue("Lamp");
      await expect(form.getByLabel("Amount (EUR)")).toHaveValue("12 * 2");
      await expect(form.getByLabel("Ben exact")).toHaveValue("24");
      await expect(form.getByLabel("Notes (optional)")).toHaveValue("For the hall");
    }
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toBeHidden();
    expect((await group.state()).expenses).toMatchObject([{ description: "Lamp", amount_cents: 2400, notes: "For the hall", splits: [{ member_id: group.people.Ben }] }]);
    expect(answers.asked).toEqual([]);
  });

  test("a payment that's being entered survives that too", async ({ page }) => {
    const { group } = await flat(page);
    await debts(group);
    await page.goto(`/groups/${group.id}`);
    const form = await settleUp(page, /^You owe Ben/);
    await form.getByLabel(/^Amount/).fill("7");
    await form.getByLabel("Note (optional)").fill("Cash");
    for (const size of [PHONE, COMPUTER]) {
      await page.setViewportSize(size);
      await expect(form.getByLabel(/^Amount/)).toHaveValue("7");
      await expect(form.getByLabel("Note (optional)")).toHaveValue("Cash");
    }
    await form.getByRole("button", { name: "Record payment" }).click();
    await expect(form).toBeHidden();
    expect((await group.state()).payments).toMatchObject([{ amount_cents: 700, note: "Cash" }]);
  });
});

for (const [device, size] of [
  ["a phone", PHONE],
  ["a computer", COMPUTER],
] as const) {
  test.describe(`the keyboard, on ${device}`, () => {
    test.use({ viewport: size });

    test("goes into what's opened and back to what opened it, and Escape closes that", async ({ page }) => {
      const { group, answers } = await flat(page);
      await debts(group);
      await group.addPayment(group.people.Dan, group.people.Anna, 100);
      await page.goto(`/groups/${group.id}`);
      for (const [opener, name] of [
        [row(page, /Lamp/), "Expense details"],
        [row(page, /Dan paid you/), "Payment details"],
        [page.getByRole("button", { name: "Add expense" }).first(), "Add an expense"],
        [page.getByRole("button", { name: "Settle up", exact: true }), "Settle up"],
      ] as const) {
        await opener.focus();
        await page.keyboard.press("Enter");
        const opened = page.getByRole("dialog", { name });
        await expect(opened).toBeVisible();
        await expect.poll(() => hasFocus(opened), name).toBe(true);
        if (size === PHONE) {
          const count = await opened.evaluate((d) => d.querySelectorAll("a, button, input, select, textarea").length);
          for (const key of ["Tab", "Shift+Tab"])
            for (let i = 0; i < count + 2; i++) {
              await page.keyboard.press(key);
              expect(await hasFocus(opened), `${name}: ${key} ${i + 1}`).toBe(true);
            }
        }
        await page.keyboard.press("Escape");
        await expect(opened).toBeHidden();
        await expect(opener, name).toBeFocused();
      }
      expect(answers.asked).toEqual([]);
    });
  });

  test.describe(`settling up, on ${device}`, () => {
    test.use({ viewport: size });

    test("starts with who owes whom, one's own debts first, and says where that leaves them", async ({ page }) => {
      const { group } = await flat(page);
      await debts(group);
      const { Anna, Ben, Cleo, Dan } = group.people;
      await page.goto(`/groups/${group.id}`);
      const form = await settleUp(page);
      await expect(form.getByRole("listitem").getByRole("button")).toHaveCount(3);
      const [mine, others] = [form.getByRole("list").first(), form.getByRole("list").last()];
      expect((await mine.getByRole("button").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).toSorted()).toEqual(["B You owe Ben €10.00", "D Dan owes you €5.00"]);
      await expect(others.getByRole("button")).toHaveText([/Ben owes Cleo €20\.00$/]);
      const [before, heading, after] = await Promise.all([mine, form.getByRole("heading", { name: "Between others" }), others].map(async (l) => (await l.boundingBox())!.y));
      expect([before < heading, heading < after]).toEqual([true, true]);

      // Each opens the form for that one, and Back leads to the list again.
      const expectForm = async (from: string, to: string, amount: string) => {
        await expect(form.getByLabel("Who paid")).toHaveValue(from);
        await expect(form.getByLabel("Paid to")).toHaveValue(to);
        await expect(form.getByLabel(/^Amount/)).toHaveValue(amount);
      };
      for (const [choice, from, to, amount] of [
        [/^You owe Ben/, Anna, Ben, "10.00"],
        [/^Dan owes you/, Dan, Anna, "5.00"],
      ] as const) {
        await form.getByRole("button", { name: choice }).click();
        await expectForm(from, to, amount);
        await form.getByRole("button", { name: "Back" }).click();
        await expect(form.getByRole("button", { name: choice })).toBeFocused();
      }
      await form.getByRole("button", { name: /^Ben owes Cleo/ }).click();
      await expectForm(Ben, Cleo, "20.00");
      await form.getByRole("button", { name: "Record payment" }).click();
      await says(page, "Recorded. Ben and Cleo are settled up.");

      await settleUp(page, /^You owe Ben/);
      await form.getByLabel(/^Amount/).fill("4");
      await form.getByRole("button", { name: "Record payment" }).click();
      await says(page, "Recorded. You still owe Ben €6.00.");
      await settleUp(page, /^Dan owes you/);
      await form.getByLabel(/^Amount/).fill("7");
      await form.getByRole("button", { name: "Record payment" }).click();
      await says(page, "Recorded. Now you owe Dan €2.00.");
    });

    test("closing it asks only if something was entered", async ({ page }) => {
      const { group, answers } = await flat(page);
      await debts(group);
      await group.addPayment(group.people.Anna, group.people.Ben, 100);
      await page.goto(`/groups/${group.id}`);
      const form = await settleUp(page);
      await page.keyboard.press("Escape");
      await expect(form).toBeHidden();
      await settleUp(page, /^You owe Ben/);
      // What's owed typed again is the same.
      await form.getByLabel(/^Amount/).fill("9");
      await form.getByRole("button", { name: "Cancel" }).click();
      await expect(form).toBeHidden();
      expect(answers.asked).toEqual([]);

      let questions = 0;
      for (const change of [
        () => form.getByLabel(/^Amount/).fill("8"),
        () => form.getByLabel("Note (optional)").fill("Cash"),
        () => form.getByLabel("Date").fill("2026-01-05"),
        () => form.getByLabel("Paid to").selectOption("Cleo"),
        async () => {
          await openParts(form);
          await form.getByRole("listitem").filter({ hasText: "Lamp" }).click();
        },
      ]) {
        await settleUp(page, /^You owe Ben/);
        await change();
        for (const close of ["Close", "Cancel", "Back"]) {
          answers.yes = false;
          await form.getByRole("button", { name: close, exact: true }).click();
          await expect.poll(() => answers.asked).toEqual(Array(++questions).fill(LOST));
          await expect(form.getByLabel("Who paid")).toBeVisible();
        }
        answers.yes = true;
        await page.keyboard.press("Escape");
        await expect(form).toBeHidden();
        expect(answers.asked).toHaveLength(++questions);
      }
      // The same for one that was recorded before.
      Object.assign(answers, { asked: [], yes: false });
      const edit = await editPayment(page, "You paid Ben");
      await edit.getByLabel(/^Amount/).fill("2");
      await page.keyboard.press("Escape");
      await expect.poll(() => answers.asked).toEqual([QUESTION]);
      await edit.getByLabel(/^Amount/).fill("1");
      await page.keyboard.press("Escape");
      await expect(edit).toBeHidden();
      expect(answers.asked).toHaveLength(1);
    });
  });
}

test("with only one debt of one's own, a phone goes straight to that", async ({ page }) => {
  const { group } = await flat(page);
  const { Anna, Ben, Cleo } = group.people;
  await group.addExpense({ paidBy: Cleo, among: [Ben], cents: 2000 });
  await group.addExpense({ paidBy: Ben, among: [Anna], cents: 1000 });
  await page.goto(`/groups/${group.id}`);
  const form = await settleUp(page);
  await expect(form.getByLabel("Paid to")).toHaveValue(Ben);
  await expect(form.getByLabel(/^Amount/)).toHaveValue("10.00");
});

for (const colorScheme of ["light", "dark"] as const)
  test(`only what one owes or is owed has the colour of that, in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const { group } = await flat(page);
    await debts(group);
    await page.goto(`/groups/${group.id}#balances`);
    const colour = (l: Locator) => l.evaluate((el) => getComputedStyle(el).color);
    const text = await colour(page.getByRole("heading", { level: 1 }));
    const main = page.getByRole("main");
    const debt = (words: string) => main.getByText(words, { exact: true }).locator("xpath=following-sibling::p[1]/span");
    const [owe, owed, others] = await Promise.all(["You owe Ben", "Dan owes you", "Ben owes Cleo"].map((words) => colour(debt(words))));
    expect(new Set([text, owe, owed]).size).toBe(3);
    expect(others).toBe(text);
    // The amount above it, which is 5 euros in all.
    await expectBalance(page, "You owe", "€5.00");
    expect(await colour(page.getByRole("region", { name: "Where you stand" }).getByText("€5.00").first())).toBe(owe);

    const form = await settleUp(page);
    const inList = (words: RegExp, amount: string) => colour(form.getByRole("button", { name: words }).getByText(amount));
    expect(await inList(/^You owe Ben/, "10.00")).toBe(owe);
    expect(await inList(/^Dan owes you/, "5.00")).toBe(owed);
    expect(await inList(/^Ben owes Cleo/, "20.00")).toBe(text);
  });

test("the details of an expense say what it means for the person looking, not only what it cost", async ({ page }) => {
  const { group } = await flat(page);
  const { Anna, Ben, Cleo, Dan } = group.people;
  await group.addExpense({ paidBy: Anna, among: [Anna, Ben, Cleo], cents: 3000, description: "Lent" });
  await group.addExpense({ paidBy: { [Anna]: 1000, [Ben]: 3000 }, among: [Anna, Ben], cents: 4000, description: "Borrowed" });
  await group.addExpense({ paidBy: Ben, among: [Cleo, Dan], cents: 900, description: "Others" });
  await group.addExpense({ paidBy: Anna, among: [Anna], cents: 800, description: "Own" });
  await page.goto(`/groups/${group.id}`);
  for (const [name, inList, inDetails, share] of [
    [/Lent/, "you lent€20.00", "You lent €20.00", "€10.00"],
    [/Borrowed/, "you borrowed€10.00", "You borrowed €10.00", "€20.00"],
    [/Others/, "not involved", "You're not part of this", null],
    [/Own/, "just you", "Just you", "€8.00"],
  ] as const) {
    await expect(row(page, name)).toContainText(inList);
    await row(page, name).click();
    await expect(dialog(page)).toContainText(inDetails);
    if (share) await expectShare(dialog(page), `You ${share}`);
    else await expect(partOf(dialog(page), 1, "You")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  }
});

test.describe("on the smallest phone", () => {
  test.use({ viewport: { width: 320, height: 568 } });

  /** What's wider than it can be: what scrolls sideways, and what's cut off without saying so. */
  const tooWide = (page: Page) =>
    page.evaluate(() => {
      const found = document.documentElement.scrollWidth > innerWidth ? [`the page: ${document.documentElement.scrollWidth}`] : [];
      for (const el of document.querySelectorAll<HTMLElement>("body *")) {
        const { overflowX, textOverflow, webkitLineClamp, position } = getComputedStyle(el);
        if (el.scrollWidth <= el.clientWidth + 1 || !el.clientWidth || overflowX === "visible" || el.closest(".sr-only, svg, input, select")) continue;
        if (textOverflow === "ellipsis" || webkitLineClamp !== "none" || position === "absolute") continue;
        found.push(`${el.tagName} ${el.className}: ${el.scrollWidth} in ${el.clientWidth}`);
      }
      return found;
    });

  test("nothing is wider than the screen, and the bar at the bottom covers nothing", async ({ page }) => {
    const long = ["Bartholomew-Alexander", "Averylongnamewithoutanyspaces", "Cleo"];
    const { anna, group } = await flat(page, long);
    const { Anna } = group.people;
    const [Ben, Long, Cleo] = long.map((name) => group.people[name]);
    await group.addExpense({ paidBy: Ben, among: [Anna, Long], cents: 123_456_789, description: "Averylongdescriptionwithoutanyspacesatall" });
    const id = await group.addItemized({ paidBy: Anna, items: [["Averylongdishwithoutanyspacesatall", 98_765_432, [Anna, Ben, Long, Cleo]]] });
    await group.addExpense({ paidBy: Long, among: [Ben], cents: 55_555_555, description: "Between the others" });
    await group.addPayment(Anna, Ben, 1234, {});
    await group.addSchedule({ paidBy: Anna, among: [Ben, Long], cents: 7_654_321, description: "Averylongrentwithoutanyspaces" });
    await anna.must("POST", group.path(`/expenses/${id}/comments`), { body: "Averylongcommentwithoutanyspaces".repeat(3) });
    await page.goto(`/groups/${group.id}`);

    for (const tab of ["Expenses", "Balances", "Insights", "Group", "Activity", "Settings", "Categories"]) {
      await openTab(page, tab);
      await expectTab(page, tab);
      if (tab === "Expenses") {
        await page.getByRole("button", { name: /^Filters/ }).click();
        await page.getByRole("button", { name: /^Repeating expenses/ }).click();
      }
      if (tab === "Balances") for (const name of long) await openPerson(page, name);
      await page.waitForLoadState("networkidle");
      expect(await tooWide(page), tab).toEqual([]);
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      const last = page.getByRole("main").locator("button:visible, a:visible, input:visible").last();
      const bar = (await page.getByRole("navigation", { name: "Primary" }).boundingBox())!;
      const box = (await last.boundingBox())!;
      expect(box.y + box.height, tab).toBeLessThanOrEqual(bar.y);
    }

    await openTab(page, "Expenses");
    const close = async () => {
      expect(await tooWide(page)).toEqual([]);
      const box = (await dialog(page).boundingBox())!;
      expect([box.x, box.x + box.width]).toEqual([0, 320]);
      await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog(page)).toHaveCount(0);
    };
    for (const name of [/Averylongdescription/, /Dinner/, /You paid Bartholomew/]) {
      await row(page, name).click();
      await expect(dialog(page)).toBeVisible();
      if (name.source === "Dinner") await expect(dialog(page).getByText(/^Averylongcomment/)).toBeVisible();
      await close();
    }
    await page.getByRole("button", { name: "Add expense" }).first().click();
    const form = dialog(page);
    await openSplit(form);
    await openMore(form);
    for (const split of ["Exact", "Percent", "Shares", "By item", "Equally"]) {
      await form.getByRole("button", { name: split, exact: true }).click();
      expect(await tooWide(page), split).toEqual([]);
    }
    await close();
    await settleUp(page);
    expect(await tooWide(page), "the list of debts").toEqual([]);
    await form.getByRole("button", { name: /^You owe Bartholomew/ }).click();
    await openParts(form);
    await close();
  });
});

test("an address can open the form for a new group or expense, once", async ({ page }) => {
  const { group } = await flat(page);
  await page.goto("/?new");
  await expect(page.getByRole("dialog", { name: "New group" })).toBeVisible();
  await expect(page).toHaveURL("/");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Your groups" })).toBeVisible();
  await expect(groupLink(page, "Flat")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);

  // The list of groups has a link like that.
  await page.getByRole("link", { name: "Add expense to Flat" }).click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await expect(form).toBeVisible();
  await expect(page).toHaveURL(`/groups/${group.id}`);
  await form.getByRole("button", { name: "Close", exact: true }).click();
  await page.reload();
  await expect(page.getByText("No expenses yet")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await page.goto(`/groups/${group.id}?add`);
  await expect(form).toBeVisible();
  await expect(page).toHaveURL(`/groups/${group.id}`);
});

test("closing the form for a new group asks only if something was typed", async ({ page }) => {
  const { answers } = await flat(page);
  await page.goto("/?new");
  const form = page.getByRole("dialog", { name: "New group" });
  const open = () => page.getByRole("button", { name: "New group" }).click();
  await expect(form).toBeVisible();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toHaveCount(0);
  await open();
  // Typed and taken out again is nothing to lose either.
  await form.getByLabel("Group name").fill("Boat");
  await form.getByLabel("Group name").fill("");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toHaveCount(0);
  expect(answers.asked).toEqual([]);

  await open();
  await form.getByLabel("Group name").fill("Boat");
  const question = "Close this without creating the group? What you typed will be lost.";
  let questions = 0;
  for (const close of ["Cancel", "Close"]) {
    await form.getByRole("button", { name: close, exact: true }).click();
    await expect.poll(() => answers.asked).toEqual(Array(++questions).fill(question));
    await expect(form.getByLabel("Group name")).toHaveValue("Boat");
  }
  answers.yes = true;
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
  expect(answers.asked).toEqual(Array(3).fill(question));
});

test("one that leads to the people goes to them, below the balances", async ({ page }) => {
  const { group } = await flat(page);
  await debts(group);
  await page.goto(`/groups/${group.id}#people`);
  await expectTab(page, "People");
  await expect(page.getByRole("heading", { name: "People" })).toBeFocused();
  await expect(page.getByRole("heading", { name: "People" })).toBeInViewport();
});

test("saving something says what came of it", async ({ page }) => {
  const { group } = await flat(page, ["Ben", "Cleo"]);
  await page.goto(`/groups/${group.id}`);
  const form = dialog(page);
  const add = async (description: string, amount: string, more: () => Promise<unknown> = async () => {}) => {
    await page.getByRole("button", { name: "Add expense" }).first().click();
    await form.getByLabel("Description").fill(description);
    await form.getByLabel("Amount (EUR)").fill(amount);
    await more();
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toHaveCount(0);
  };
  await add("Lamp", "36");
  await says(page, "Added. You lent €24.00.");
  await add("Taxi", "9", async () => {
    await openSplit(form);
    await form.getByLabel("Paid by").selectOption("Ben");
  });
  await says(page, "Added. You borrowed €3.00.");
  await add("Refund", "9", async () => {
    await openMore(form);
    await form.getByRole("button", { name: "Money back", exact: true }).click();
  });
  await says(page, "Added. You owe €6.00.");
  await add("Rent", "9", async () => {
    await openMore(form);
    await form.getByLabel("Repeat").selectOption("Every month");
  });
  await says(page, "Added. It repeats every month.");

  await row(page, /Lamp/).click();
  await form.getByRole("button", { name: "Edit" }).click();
  await form.getByLabel("Description").fill("Big lamp");
  await form.getByRole("button", { name: "Save" }).click();
  await says(page, "Saved.");
  await row(page, /Big lamp/).click();
  await form.getByRole("button", { name: "Delete" }).click();
  await form.getByRole("button", { name: "Delete" }).click();
  await says(page, "Deleted. You can restore it under Group, in Deleted items.");
  await openTab(page, "People");
  await page.getByLabel("Add a person").fill("Eve");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await says(page, "Added Eve.");
});
