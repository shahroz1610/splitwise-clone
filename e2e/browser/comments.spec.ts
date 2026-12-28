import { expect, openTab, signInAs, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

test("two people talk about an expense", async ({ page }) => {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { name: "Flat", people: ["Ben"] });
  await group.join(ben, "Ben");
  const id = await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Lamp" });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);

  await page.getByRole("button", { name: /Lamp/ }).click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  const comments = details.getByRole("region", { name: "Comments" });
  const box = comments.getByLabel("Add a comment");
  await expect(comments.getByRole("button", { name: "Send" })).toBeDisabled();
  await box.fill("Which <b>room</b>?\nMine?");
  await comments.getByRole("button", { name: "Send" }).click();
  const first = comments.getByRole("listitem").first();
  await expect(first).toContainText("You");
  // Shown as typed: the tags as text, and the second line below the first.
  const text = first.getByText("Which <b>room</b>?");
  expect(await text.innerText()).toBe("Which <b>room</b>?\nMine?");
  await expect(box).toHaveValue("");

  // Ben answers while Anna is typing. His answer shows when she comes back to the window, and her text stays.
  await box.fill("Not sent yet");
  await ben.must("POST", group.path(`/expenses/${id}/comments`), { body: "The hall" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(comments.getByRole("listitem")).toHaveCount(2);
  await expect(comments.getByRole("listitem").last()).toContainText("Ben · just now");
  await expect(comments.getByRole("listitem").last()).toContainText("The hall");
  await expect(box).toHaveValue("Not sent yet");

  // Only her own can be deleted, after a confirmation.
  const remove = comments.getByRole("button", { name: "Delete your comment" });
  await expect(remove).toHaveCount(1);
  await remove.click();
  await comments.getByRole("button", { name: "Keep" }).click();
  await remove.click();
  await expect(comments.getByText("Delete this comment for good?")).toBeVisible();
  await expect(comments.getByRole("listitem")).toHaveCount(2);
  await comments.getByRole("button", { name: "Delete comment" }).click();
  await expect(comments.getByRole("listitem")).toHaveCount(1);
  await expect(comments).not.toContainText("room");
  await expect(box).toHaveValue("Not sent yet");

  await details.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: /Lamp\s*1\s*comment/ })).toBeVisible();
  await openTab(page, "Activity");
  await expect(page.getByText("Commented on “Lamp”")).toHaveCount(2);
});

test("an expense that someone else deletes while it's open says so", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", people: ["Ben"] });
  const id = await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Lamp" });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: /Lamp/ }).click();
  const comments = page.getByRole("region", { name: "Comments" });
  await comments.getByLabel("Add a comment").fill("Too late");
  await anna.must("DELETE", group.path(`/expenses/${id}`));
  await comments.getByRole("button", { name: "Send" }).click();
  await expect(comments.getByText("Expense not found.")).toBeVisible();
  await expect(comments.getByText("This was deleted in the meantime.")).toBeVisible();
  await expect(comments.getByLabel("Add a comment")).toHaveValue("Too late");
});
