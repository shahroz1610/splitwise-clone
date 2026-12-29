import { devices } from "@playwright/test";
import { expect, expectBalance, INTERCEPT, openTab, signInAs, test, twoFrames } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

const CSV = `Date,Description,Category,Cost,Currency,Anna,Benny,Cleo

2026-07-04,"Dinner, by the sea",Dining out,30.00,EUR,20.00,-10.00,-10.00
2026-07-05,Benny paid Anna,Payment,5.00,EUR,-5.00,5.00,0.00
2026-07-06,Hotel,Hotel,90.00,EUR,20.00,10.00,-30.00
2026-07-07,Taxi,Taxi,10.00,USD,5.00,-5.00,0.00
2026-07-08,Snack,General,12.500,EUR,5.00,-5.00,0.00

2026-08-02,Total balance, , ,EUR,40.00,0.00,-40.00
`;
const upload = (text: string) => ({ name: "trip_2026-08-02_export.csv", mimeType: "text/csv", buffer: Buffer.from(text) });

test("look at a file from Splitwise, say who is who, import it, and import it again", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Trip", currency: "EUR", people: ["Ben"] });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await openTab(page, "Settings");
  const input = page.getByLabel("File from Splitwise");
  await input.setInputFiles(upload("hello"));
  await expect(page.getByText(/doesn't look like a spreadsheet exported from Splitwise/)).toBeVisible();
  await input.setInputFiles({ name: "x.csv", mimeType: "text/csv", buffer: Buffer.from([0x44, 0xfc, 0x72]) });
  await expect(page.getByText(/letters in this file can't be read/)).toBeVisible();

  await input.setInputFiles(upload(CSV));
  const dialog = page.getByRole("dialog", { name: "Import from Splitwise" });
  await expect(dialog.getByText("2 expenses, €120.00 in total")).toBeVisible();
  await expect(dialog.getByText("1 payment, €5.00 in total")).toBeVisible();
  await dialog.getByText("1 row can't be imported").click();
  await expect(dialog.getByText("“12.500” could be two different amounts.")).toBeVisible();
  await dialog.getByText("1 row left out").click();
  await expect(dialog.getByText("It's in USD, and this group is in EUR.")).toBeVisible();
  await expect(dialog.getByText("Who paid is assumed for 1 row")).toBeVisible();

  // Anna was found by her name. The others have to be chosen.
  const save = dialog.getByRole("button", { name: "Import 3 rows" });
  await expect(dialog.getByLabel("Anna is")).toHaveValue(group.people.Anna);
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Cleo is").selectOption("Someone new");
  await expect(dialog.getByLabel("Name for Cleo")).toHaveValue("Cleo");
  await dialog.getByLabel("Benny is").selectOption("Anna");
  await expect(dialog.getByText("Anna is chosen twice. Each person in the file has to be someone else.")).toBeVisible();
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Benny is").selectOption("Ben");
  await expect(dialog.getByText("+€35.00")).toBeVisible();
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Imported 2 expenses and 1 payment.")).toBeVisible();

  await input.setInputFiles(upload(CSV));
  await expect(dialog.getByText("There's nothing new to import in this file.")).toBeVisible();
  await expect(dialog.getByText("3 rows were imported before, and won't be imported again.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).last().click();

  // Hotel was changed there, and is another row now.
  await input.setInputFiles(upload(CSV.replace("Hotel,Hotel", "Hostel,Hotel")));
  await dialog.getByText("1 row imported before isn't in this file").click();
  await expect(dialog.getByRole("listitem").filter({ hasText: "Hotel" })).toContainText("€90.00");
  await dialog.getByText("1 row may be in the group already").click();
  await expect(dialog.getByRole("button", { name: "Import 1 row" })).toBeVisible();
  await dialog.getByRole("checkbox", { name: "Import Hostel" }).uncheck();
  await expect(dialog.getByText("Everything that's new is left out.")).toBeVisible();
  await expect(dialog.getByText("Who is who?")).toBeHidden();
  await dialog.getByRole("button", { name: "Import all of these" }).click();
  await expect(dialog.getByRole("button", { name: "Import 1 row" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await openTab(page, "Activity");
  await expect(page.getByText("Imported 2 expenses and 1 payment from Splitwise, and added Cleo to the group")).toBeVisible();
  await openTab(page, "Expenses");
  await expectBalance(page, "You are owed", "€35.00");
  await expect(page.getByRole("button", { name: /Dinner, by the sea/ })).toBeVisible();
});

test("every row that may be there already can be left out by itself, however many there are", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Trip", currency: "EUR", people: ["Ben"] });
  const csv = (what: string) =>
    `Date,Description,Category,Cost,Currency,Anna,Ben\n\n${Array.from({ length: 130 }, (_, n) => `2026-07-04,${what} ${n},General,30.00,EUR,15.00,-15.00\n`).join("")}`;
  await anna.must("POST", group.path("/import"), { csv: csv("Old"), people: [{ member_id: group.people.Anna }, { member_id: group.people.Ben }] });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}#settings`);
  await page.getByLabel("File from Splitwise").setInputFiles(upload(csv("New")));
  const dialog = page.getByRole("dialog", { name: "Import from Splitwise" });
  await dialog.getByText("130 rows may be in the group already").click();
  await expect(dialog.getByRole("checkbox")).toHaveCount(100);
  await dialog.getByRole("button", { name: "Show more (30 left)" }).first().click();
  await dialog.getByRole("checkbox", { name: "Import New 129" }).uncheck();
  await dialog.getByRole("button", { name: "Import 129 rows" }).click();
  await expect(page.getByText("Imported 129 expenses and 0 payments.")).toBeVisible();
  const names = (await group.state()).expenses.map((e) => e.description);
  expect([names.length, names.includes("New 128"), names.includes("New 129")]).toEqual([259, true, false]);
});

test.describe("another file while the preview of one is next to the page", () => {
  const { isMobile, hasTouch } = devices["Desktop Chrome"];
  test.use({ ...INTERCEPT, viewport: { width: 1440, height: 900 }, isMobile, hasTouch });

  /** One expense of 30 euros that Anna paid and the others share, with a column for each of `people`. */
  const file = (what: string, people: string[]) => {
    const share = 30 / (people.length - 1);
    const net = people.map((name) => (name === "Anna" ? "30.00" : `-${share.toFixed(2)}`));
    return upload(`Date,Description,Category,Cost,Currency,${people.join(",")}\n\n2026-07-04,${what},General,30.00,EUR,${net.join(",")}\n`);
  };

  for (const [what, second, late] of [
    ["with the people in another order", ["Cleo", "Anna", "Ben"], false],
    ["with one more person", ["Dan", "Anna", "Ben", "Cleo"], false],
    ["and the first one's answer comes after the second's", ["Cleo", "Anna", "Ben"], true],
  ] as const) {
    test(`${what}: it starts afresh, and what's imported is right`, async ({ page }) => {
      const anna = await newUser("Anna");
      const group = await newGroup(anna, { name: "Trip", currency: "EUR", people: ["Ben", "Cleo"] });
      await signInAs(page, anna);
      const asked: string[] = [];
      page.on("dialog", (d) => {
        asked.push(d.message());
        return d.dismiss();
      });
      await page.goto(`/groups/${group.id}#settings`);
      const input = page.getByLabel("File from Splitwise");
      const dialog = page.getByRole("dialog", { name: "Import from Splitwise" });
      let letGo = () => {};
      const held = new Promise<void>((resolve) => (letGo = resolve));
      const first = (r: { postData(): string | null }) => Boolean(r.postData()?.includes("First"));
      if (late)
        await page.route("**/import/preview", async (route) => {
          if (first(route.request())) await held;
          await route.continue();
        });
      const asksFirst = page.waitForRequest((r) => r.url().endsWith("/import/preview") && first(r));
      await input.setInputFiles(file("First", ["Anna", "Ben", "Cleo"]));
      await asksFirst;
      if (!late) await expect(dialog.getByLabel("Ben is")).toHaveValue(group.people.Ben);
      await input.setInputFiles(file("Second", [...second]));
      // The order of the rows says whose file it is.
      const rows = dialog.getByRole("combobox");
      const expected = second.map((name) => (name === "Dan" ? "" : group.people[name]));
      const check = async () => {
        await expect(dialog).toHaveCount(1);
        await expect.poll(() => rows.evaluateAll((all) => all.map((el) => (el as HTMLSelectElement).value))).toEqual(expected);
      };
      await check();
      if (late) {
        const answer = page.waitForResponse((r) => r.url().endsWith("/import/preview") && first(r.request()));
        letGo();
        await (await answer).finished();
        await twoFrames(page);
        await check();
      }
      const save = dialog.getByRole("button", { name: "Import 1 row" });
      if (second.length > 3) {
        await expect(save).toBeDisabled();
        await dialog.getByLabel("Dan is").selectOption("Someone new");
      }
      const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/import"));
      await save.click();
      const body = (await sent).postDataJSON();
      expect(body.csv).toContain("Second");
      expect(body.people).toEqual(second.map((name) => (name === "Dan" ? { name } : { member_id: group.people[name] })));
      await expect(page.getByText("Imported 1 expense and 0 payments.")).toBeVisible();
      const { expenses, members } = await group.state();
      expect(expenses).toMatchObject([{ description: "Second", amount_cents: 3000 }]);
      const share = 3000 / (second.length - 1);
      const names = Object.fromEntries(expenses[0].splits.filter((s) => s.share_cents).map((s) => [members.find((m) => m.id === s.member_id)!.name, s.share_cents]));
      expect(names).toEqual(Object.fromEntries(second.filter((name) => name !== "Anna").map((name) => [name, share])));
      expect(asked).toEqual([]);
    });
  }

  test("asks first if something was chosen for the one that's there", async ({ page }) => {
    const anna = await newUser("Anna");
    const group = await newGroup(anna, { name: "Trip", currency: "EUR", people: ["Ben", "Cleo"] });
    await signInAs(page, anna);
    const asked: string[] = [];
    let yes = false;
    page.on("dialog", (d) => {
      asked.push(d.message());
      return yes ? d.accept() : d.dismiss();
    });
    await page.goto(`/groups/${group.id}#settings`);
    const input = page.getByLabel("File from Splitwise");
    const dialog = page.getByRole("dialog", { name: "Import from Splitwise" });
    await input.setInputFiles(file("First", ["Anna", "Benny", "Cleo"]));
    await dialog.getByLabel("Benny is").selectOption("Ben");
    const other = file("Second", ["Cleo", "Anna", "Ben"]);
    await input.setInputFiles(other);
    const question = "Close this without importing? What you chose here will be lost.";
    await expect.poll(() => asked).toEqual([question]);
    await expect(dialog.getByLabel("Benny is")).toHaveValue(group.people.Ben);
    yes = true;
    await input.setInputFiles(other);
    for (const name of ["Cleo", "Anna", "Ben"]) await expect(dialog.getByLabel(`${name} is`)).toHaveValue(group.people[name]);
    await expect(dialog.getByRole("combobox")).toHaveCount(3);
    expect(asked).toEqual([question, question]);
  });
});
