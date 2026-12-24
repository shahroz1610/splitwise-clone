import { expect, openTab, signInAs, stat, test } from "../support/browser";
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
  await expect(stat(page, "Your balance")).toHaveText("+€35.00");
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
