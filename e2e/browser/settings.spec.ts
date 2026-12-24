import { expect, INTERCEPT, signInAs, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

test.use(INTERCEPT);

const STATE = "**/api/groups/*/state";

test("saved settings stay on screen when refreshing fails, over several saves", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Before", currency: "USD" });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}#settings`);
  const name = page.getByLabel("Group name");
  const currency = page.getByLabel(/^Currency/);
  const save = page.getByRole("button", { name: "Save changes" });
  const saved = page.getByText("Saved", { exact: true });
  await expect(name).toHaveValue("Before");

  // The save works, but loading the group again afterwards doesn't.
  await page.route(STATE, (route) => route.abort());
  let refreshed = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/state"));
  await name.fill("After");
  await save.click();
  await refreshed;
  await expect(saved).toBeVisible();
  await expect(name).toHaveValue("After");

  // A second one must not bring back the old name, nor send the new one again.
  refreshed = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/state"));
  const patch = page.waitForRequest((r) => r.method() === "PATCH");
  await currency.selectOption("EUR");
  await expect(saved).toBeHidden();
  await save.click();
  expect((await patch).postDataJSON()).toEqual({ currency: "EUR" });
  await refreshed;
  await expect(saved).toBeVisible();
  await expect(name).toHaveValue("After");
  await expect(currency).toHaveValue("EUR");
  expect((await group.state()).settings).toMatchObject({ group_name: "After", currency: "EUR" });

  // Once it loads again, what's stored wins: here, another name someone gave it since.
  await anna.must("PATCH", group.path("/settings"), { group_name: "Latest" });
  await page.unroute(STATE);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("heading", { name: "Latest" })).toBeVisible();
  await expect(name).toHaveValue("Latest");
  await expect(currency).toHaveValue("EUR");
});

test("fields are locked while saving, and a refused save keeps what was typed", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Before" });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}#settings`);
  const name = page.getByLabel("Group name");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/settings", async (route) => {
    await held;
    await route.fulfill({ status: 500, json: { error: "Not today." } });
  });
  await name.fill("After");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(name).toBeDisabled();
  await expect(page.getByLabel(/^Currency/)).toBeDisabled();
  release();
  await expect(page.getByText("Not today.")).toBeVisible();
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue("After");
  await expect(page.getByText("Saved", { exact: true })).toBeHidden();
});
