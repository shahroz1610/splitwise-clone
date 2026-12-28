import { emailedCode } from "../../scripts/mailbox";
import { expect, fillSignIn, INTERCEPT, submit, test } from "../support/browser";
import { createAccount, newGroup, newUser, PASSCODE, PASSWORD, stack, uniqueEmail } from "../support/fixtures";

test("sign up with the emailed code, then create a first group", async ({ page }) => {
  const email = uniqueEmail("nina");
  await page.goto("/");
  await page.getByRole("button", { name: "Create account" }).first().click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: false }).first().fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await submit(page, "Create account").click();

  await page.getByLabel("Confirmation code").fill(await emailedCode(stack, email));
  await submit(page, "Verify code").click();
  await expect(page.getByText("No groups yet")).toBeVisible();

  await page.getByRole("button", { name: "New group" }).click();
  const dialog = page.getByRole("dialog", { name: "New group" });
  await dialog.getByLabel("Group name").fill("Flat");
  await dialog.getByLabel("Currency").selectOption("EUR");
  await dialog.getByLabel("Your name in the group").fill("Nina");
  await dialog.getByLabel("Passcode").fill("wrong");
  await dialog.getByRole("button", { name: "Create group" }).click();
  await expect(dialog.getByText("That passcode isn't right.")).toBeVisible();
  await dialog.getByLabel("Passcode").fill(PASSCODE);
  await dialog.getByRole("button", { name: "Create group" }).click();
  await expect(page.getByRole("heading", { name: "Flat" })).toBeVisible();
  await expect(page).toHaveURL(/\/groups\/[0-9a-f-]{36}$/);
});

test("sign in, after a wrong password", async ({ page }) => {
  const anna = await createAccount("Anna");
  await page.goto("/");
  await fillSignIn(page, anna.email, "not-my-password");
  await expect(page.getByText(/incorrect/i)).toBeVisible();
  await fillSignIn(page, anna.email, PASSWORD);
  await expect(page.getByText("No groups yet")).toBeVisible();
  // The session outlives the page.
  await page.reload();
  await expect(page.getByText("No groups yet")).toBeVisible();
});

test("reset a forgotten password with the emailed code", async ({ page }) => {
  const anna = await createAccount("Anna");
  await page.goto("/");
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByLabel("Email").fill(anna.email);
  await submit(page, "Send code").click();
  await page.getByLabel("Confirmation code").fill(await emailedCode(stack, anna.email));
  await page.getByLabel(/^New password/).fill("a-new-password");
  await page.getByLabel("Confirm new password").fill("a-new-password");
  await submit(page, "Update password").click();
  await expect(page.getByText("No groups yet")).toBeVisible();

  await expect(anna.signIn("a-new-password")).resolves.toBeDefined();
  await expect(anna.signIn(PASSWORD)).rejects.toThrow();
});

test.describe("on a slow connection", () => {
  test.use(INTERCEPT);

  test("tapping again while the page loads after signing in does nothing", async ({ page }) => {
    const email = uniqueEmail("nina");
    await page.goto("/");
    await page.getByRole("button", { name: "Create account" }).first().click();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByLabel("Confirm password").fill(PASSWORD);
    await submit(page, "Create account").click();
    await page.getByLabel("Confirmation code").fill(await emailedCode(stack, email));

    let verified = 0;
    page.on("request", (r) => void (r.url().endsWith("/auth/email/verify") && verified++));
    // Hold back the reload.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const reloading = new Promise<void>((resolve) => {
      void page.route("/", async (route) => {
        resolve();
        await held;
        await route.continue();
      });
    });
    // Taps come from inside the page, because Playwright's own wait for the next one while this one is leaving.
    const taps: { usable: boolean }[] = [];
    await page.exposeFunction("tapped", (usable: boolean) => void taps.push({ usable }));
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>("form button[type=submit]")!;
      button.click();
      setInterval(() => {
        (window as unknown as { tapped: (usable: boolean) => void }).tapped(!button.disabled);
        button.click();
      }, 20);
    });
    await reloading;
    const before = taps.length;
    await expect.poll(() => taps.length).toBeGreaterThan(before + 10);
    release();

    await expect(page.getByText("No groups yet")).toBeVisible();
    expect(taps.filter((t) => t.usable)).toEqual([]);
    expect(verified).toBe(1);
  });
});

test("join by invite while signed out, by claiming a person", async ({ page }) => {
  const group = await newGroup(await newUser("Anna"), { name: "Flat", people: ["Ben", "Cleo"] });
  const ben = await createAccount("Benjamin");
  const invite = `/join/${await group.inviteCode()}`;

  await page.goto(invite);
  await expect(page.getByText("Sign in or create an account to join the group")).toBeVisible();
  await fillSignIn(page, ben.email, PASSWORD);
  await expect(page.getByText("Join Flat")).toBeVisible();
  await expect(page).toHaveURL(invite);
  // Anna has joined already, so she isn't offered.
  await expect(page.getByRole("listitem")).toHaveText([/Ben/, /Cleo/, /I'm not listed/]);
  await page.getByRole("button", { name: "Ben", exact: true }).click();
  await page.getByRole("button", { name: "Join group" }).click();

  await expect(page).toHaveURL(`/groups/${group.id}`);
  await expect(page.getByRole("heading", { name: "Flat" })).toBeVisible();
  await expect(page.getByText("3 people")).toBeVisible();
  expect((await group.state()).members.find((m) => m.name === "Ben")).toMatchObject({ linked: true, email: ben.email });
});
