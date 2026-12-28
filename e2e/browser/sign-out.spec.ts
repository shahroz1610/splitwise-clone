import { expect, fillSignIn, INTERCEPT, signInAs, test } from "../support/browser";
import { createAccount, newGroup, newUser, PASSWORD, User } from "../support/fixtures";
import { readSession, refresh } from "../support/session";

const signOutButton = { name: "Sign out", exact: true };

/** The same account on another device. */
async function createSession(email: string) {
  const user = new User("Other", email);
  await user.signIn();
  return user;
}

async function secretHouse() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "SecretHouse", people: ["Ben"] });
  await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "SecretDinner" });
  return { anna, group };
}

test("Back after signing out shows the sign-in screen, not the group", async ({ page }) => {
  const { anna, group } = await secretHouse();
  await signInAs(page, anna);
  await page.goto("/");
  await page.getByRole("link", { name: /SecretHouse/ }).click();
  await expect(page.getByText("SecretDinner")).toBeVisible();
  // Runs again if the frozen page is restored, and remembers whether it was hidden at that point.
  await page.evaluate(() => {
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) sessionStorage.setItem("restored", getComputedStyle(document.documentElement).display);
    });
  });
  await page.getByRole("button", signOutButton).click();
  await expect(page.getByLabel("Email")).toBeVisible();

  await page.goBack({ waitUntil: "commit" });
  await expect(page).toHaveURL(`/groups/${group.id}`);
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByText(/Secret/)).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("restored"))).toBe("none");
});

test("the same after opening the group by its address", async ({ page }) => {
  const { anna, group } = await secretHouse();
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByText("SecretDinner")).toBeVisible();
  await page.getByRole("button", signOutButton).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  await page.goBack({ waitUntil: "commit" });
  await expect(page).toHaveURL(`/groups/${group.id}`);
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByText(/Secret/)).toHaveCount(0);
});

test("the next person to sign in sees nothing of the last one", async ({ page }) => {
  const { anna, group } = await secretHouse();
  const ben = await createAccount("Ben");
  await signInAs(page, anna);
  await page.goto("/");
  await page.getByRole("link", { name: /SecretHouse/ }).click();
  await expect(page.getByText("SecretDinner")).toBeVisible();
  // The session ends without the Sign out button, as when it expires.
  await page.context().clearCookies();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await fillSignIn(page, ben.email, PASSWORD);
  await expect(page.getByText("Group not found")).toBeVisible();
  await expect(page).toHaveURL(`/groups/${group.id}`);
  expect(await page.content()).not.toContain("Secret");
});

test("on all devices, from Settings", async ({ page }) => {
  const { anna, group } = await secretHouse();
  await signInAs(page, anna);
  const other = await createSession(anna.email);
  await page.goto(`/groups/${group.id}#settings`);
  await page.getByRole("button", { name: "Sign out on all devices" }).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  expect((await refresh(readSession(other).data)).status).toBe(400);
});

test.describe("when something goes wrong", () => {
  test.use(INTERCEPT);

  test("one that leaves the session open on the server says so on the sign-in screen", async ({ page }) => {
    const { anna, group } = await secretHouse();
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}#settings`);
    await page.route("**/auth/signout", async (route) => route.fulfill({ response: await route.fetch(), json: { ok: false, warning: "Not quite signed out." } }));
    await page.getByRole("button", { name: "Sign out on all devices" }).click();
    await expect(page.getByText("Not quite signed out.")).toBeVisible();
    await expect(page.getByLabel("Email")).toBeVisible();
  });

  test("a sign-out that fails says so", async ({ page }) => {
    const { anna, group } = await secretHouse();
    await signInAs(page, anna);
    const failed = page.getByRole("alert").filter({ hasText: "you're still signed in" });
    for (const path of ["/", `/groups/${group.id}`]) {
      await page.goto(path);
      await expect(page.getByText("SecretHouse")).toBeVisible();
      await page.route("**/auth/signout", (route) => route.fulfill({ status: 500, json: { error: "Something went wrong." } }));
      await page.getByRole("button", signOutButton).click();
      await expect(failed).toBeVisible();
      await page.unroute("**/auth/signout");
    }
    await page.getByRole("button", signOutButton).click();
    await expect(page.getByLabel("Email")).toBeVisible();
  });

  test("without an answer this browser forgets the sign-in, and says that the session is still open", async ({ page }) => {
    const { anna, group } = await secretHouse();
    await signInAs(page, anna);
    await page.goto(`/groups/${group.id}`);
    await expect(page.getByText("SecretDinner")).toBeVisible();
    await page.route("**/auth/signout", (route) => route.abort());
    await page.getByRole("button", signOutButton).click();
    await expect(page.getByText("the session couldn't be ended for good")).toBeVisible();
    await expect(page.getByLabel("Email")).toBeVisible();
    expect((await page.context().cookies()).filter((c) => c.name.startsWith("sb-"))).toEqual([]);
    await page.goto(`/groups/${group.id}`);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByText(/Secret/)).toHaveCount(0);
  });
});
