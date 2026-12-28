import type { Page } from "@playwright/test";
import { receiptImage } from "../../scripts/receipt-image";
import { expect, holdNext, INTERCEPT, openTab, signInAs, test } from "../support/browser";
import { type Group, newGroup, newUser } from "../support/fixtures";
import { EXIF, SECRET, withSegments } from "../support/images";

async function flat(page: Page) {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Flat", people: ["Ben"] });
  await signInAs(page, anna);
  return { anna, group };
}

/** A photo as from a phone: a big JPEG, lying on its side, that says so and where it was taken. */
async function phonePhoto(page: Page) {
  const base64 = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 3000, height: 2250 });
    const context = canvas.getContext("2d")!;
    // Noise, because that's what makes a photo big.
    const noise = context.createImageData(3000, 2250);
    for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
    context.putImageData(noise, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
  });
  return { name: "IMG_1.jpg", mimeType: "image/jpeg", buffer: withSegments(Buffer.from(base64, "base64"), EXIF) };
}

const screenshot = (width = 800, height = 1200) => ({ name: "receipt.png", mimeType: "image/png", buffer: Buffer.from(receiptImage(width, height)) });

async function fillExpense(page: Page, description: string) {
  await page.getByRole("button", { name: "Add expense" }).first().click();
  const form = page.getByRole("dialog", { name: "Add an expense" });
  await form.getByLabel("Description").fill(description);
  await form.getByLabel(/^Amount/).fill("12");
  return form;
}

/** What the server has for the only expense of the group. */
async function savedPhotos(group: Group) {
  const { expenses, photos } = await group.state();
  expect(expenses).toHaveLength(1);
  return { ids: photos[expenses[0].id] ?? [], path: group.path(`/expenses/${expenses[0].id}/photos`) };
}

test("add an expense with photos of the receipt, look at them, and remove one", async ({ page }) => {
  const { anna, group } = await flat(page);
  await page.goto(`/groups/${group.id}`);
  const form = await fillExpense(page, "Lamp");
  await form.getByLabel("Choose photos").setInputFiles([await phonePhoto(page), screenshot(), screenshot()]);
  await expect(form.getByRole("img", { name: "New photo 3" })).toBeVisible({ timeout: 20_000 });
  await form.getByRole("button", { name: "Leave out new photo 3" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();

  // The first one was sent upright, smaller, and without where it was taken.
  const { ids, path } = await savedPhotos(group);
  expect(ids).toHaveLength(2);
  const first = await anna.send("GET", `${path}/${ids[0]}`);
  expect(first.headers.get("content-type")).toBe("image/jpeg");
  expect(first.bytes.length).toBeLessThan(1.5 * 1024 * 1024);
  expect(Buffer.from(first.bytes).includes(SECRET)).toBe(false);

  await page.getByRole("button", { name: /Lamp\s*2\s*photos/ }).click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  const thumbnail = details.getByRole("button", { name: "Open photo 1 of 2" });
  await expect.poll(() => thumbnail.locator("img").evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([1500, 2000]);

  // With the keyboard only.
  await thumbnail.press("Enter");
  const viewer = page.getByRole("dialog", { name: "Photo", exact: true });
  await expect(viewer.getByRole("img", { name: "Photo 1 of 2 of “Lamp”" })).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Close photo" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByRole("img", { name: "Photo 2 of 2 of “Lamp”" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByText("2 of 2", { exact: true })).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    // Nothing behind it can be reached. In between, it's the browser's own buttons' turn.
    expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest("dialog") !== null)).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(details).toBeVisible();
  await expect(details.getByRole("button", { name: "Open photo 2 of 2" })).toBeFocused();

  await thumbnail.click();
  await viewer.getByRole("button", { name: "Remove photo" }).click();
  await expect(viewer.getByText("Remove this photo for good?")).toBeVisible();
  await viewer.getByRole("button", { name: "Keep" }).click();
  await viewer.getByRole("button", { name: "Remove photo" }).click();
  await viewer.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(viewer.getByRole("img", { name: "Photo 1 of 1 of “Lamp”" })).toBeVisible();
  expect((await savedPhotos(group)).ids).toEqual([ids[1]]);
  await viewer.getByRole("button", { name: "Remove photo" }).click();
  await viewer.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(viewer).toBeHidden();
  await expect(details.getByRole("button", { name: /Open photo/ })).toHaveCount(0);
  await expect(details.getByRole("region", { name: "Photos" })).toBeFocused();

  await details.getByRole("button", { name: "Close" }).click();
  await openTab(page, "Activity");
  await expect(page.getByText("Added a photo to “Lamp”")).toHaveCount(2);
  await expect(page.getByText("Removed a photo from “Lamp”")).toHaveCount(2);
});

test("add photos to an expense that's already there, up to five", async ({ page }) => {
  const { group } = await flat(page);
  await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Lamp" });
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: /Lamp/ }).click();
  const details = page.getByRole("dialog", { name: "Expense details" });
  await details.getByLabel("Take a photo").setInputFiles(screenshot());
  await expect(details.getByRole("button", { name: "Open photo 1 of 1" })).toBeVisible();

  // One of these can't be opened, and the one after it doesn't fit.
  await details.getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit expense" });
  await form
    .getByLabel("Choose photos")
    .setInputFiles([{ name: "IMG_2.HEIC", mimeType: "image/heic", buffer: Buffer.from("not decodable here") }, screenshot(), screenshot(), screenshot(), screenshot()]);
  await expect(form.getByText("An expense can have up to 5 photos, so 1 photo had to be left out.")).toBeVisible();
  await expect(form.getByText("This browser can't open “IMG_2.HEIC”, because it's in Apple's HEIC format.")).toBeVisible();
  await expect(form.getByRole("img", { name: /New photo/ })).toHaveCount(3);
  await form.getByLabel("Choose photos").setInputFiles(screenshot());
  await expect(form.getByText("That's the most photos an expense can have.")).toBeVisible();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  expect((await savedPhotos(group)).ids).toHaveLength(5);
  await page.getByRole("button", { name: /Lamp\s*5\s*photos/ }).click();
  await expect(details.getByText("That's the most photos an expense can have.")).toBeVisible();
});

test("the details of an expense say which photos were left out, until the next try", async ({ page }) => {
  const { group } = await flat(page);
  await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Lamp" });
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: /Lamp/ }).click();
  const photos = page.getByRole("region", { name: "Photos" });
  const heic = { name: "IMG_2.HEIC", mimeType: "image/heic", buffer: Buffer.from("not decodable here") };
  await photos.getByLabel("Choose photos").setInputFiles([heic, screenshot(), screenshot(), screenshot(), screenshot(), screenshot()]);
  await expect(photos.getByRole("button", { name: "Open photo 4 of 4" })).toBeVisible();
  await expect(photos.getByRole("button", { name: "Add photos" })).toBeVisible();
  const tooMany = photos.getByText("An expense can have up to 5 photos, so 1 photo had to be left out.");
  await expect(tooMany).toBeVisible();
  await expect(photos.getByText("This browser can't open “IMG_2.HEIC”, because it's in Apple's HEIC format.")).toBeVisible();
  await photos.getByLabel("Choose photos").setInputFiles(screenshot());
  await expect(photos.getByRole("button", { name: "Open photo 5 of 5" })).toBeVisible();
  await expect(tooMany).toHaveCount(0);
});

test("photos aren't left behind in the browser", async ({ page }) => {
  const { anna, group } = await flat(page);
  const id = await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Lamp" });
  const photo = crypto.randomUUID();
  await anna.must("PUT", group.path(`/expenses/${id}/photos/${photo}`), new Blob([Buffer.from(receiptImage())]));
  // The second time, the service worker is in charge.
  await page.goto(`/groups/${group.id}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.getByRole("button", { name: /Lamp/ }).click();
  const image = page.getByRole("button", { name: "Open photo 1 of 1" }).locator("img");
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(600);
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  const left = await page.evaluate(
    async (url) => {
      const fromHttpCache = await fetch(url, { cache: "only-if-cached", mode: "same-origin" }).then(
        (r) => r.ok,
        () => false,
      );
      return { fromHttpCache, fromWorker: Boolean(await caches.match(url)), status: (await fetch(url)).status };
    },
    group.path(`/expenses/${id}/photos/${photo}`),
  );
  expect(left).toEqual({ fromHttpCache: false, fromWorker: false, status: 401 });
});

test.describe("a photo that takes a while to remove", () => {
  test.use(INTERCEPT);

  test("leaves the focus and what's open alone once the viewer is closed", async ({ page }) => {
    const { anna, group } = await flat(page);
    const id = await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Lamp" });
    const add = () => anna.must("PUT", group.path(`/expenses/${id}/photos/${crypto.randomUUID()}`), new Blob([Buffer.from(receiptImage())]));
    await add();
    await page.goto(`/groups/${group.id}`);
    await page.getByRole("button", { name: /Lamp/ }).click();
    const details = page.getByRole("dialog", { name: "Expense details" });
    const viewer = page.getByRole("dialog", { name: "Photo", exact: true });
    const comment = details.getByRole("textbox", { name: /comment/i });
    const removeSlowly = async () => {
      await details.getByRole("button", { name: "Open photo 1 of 1" }).click();
      await viewer.getByRole("button", { name: "Remove photo" }).click();
      const letGo = await holdNext(page, "DELETE", "/photos/");
      await viewer.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(viewer.getByRole("button", { name: "Remove", exact: true })).toBeDisabled();
      await viewer.getByRole("button", { name: "Close photo" }).click();
      await expect(viewer).toBeHidden();
      return letGo;
    };

    let letGo = await removeSlowly();
    await comment.fill("Which lamp?");
    await letGo();
    await expect(details.getByRole("button", { name: /Open photo/ })).toHaveCount(0);
    await expect(comment).toBeFocused();

    // Nor does it close the viewer if that was opened again.
    await add();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    letGo = await removeSlowly();
    await details.getByRole("button", { name: "Open photo 1 of 1" }).click();
    await letGo();
    await expect(viewer.getByText("This photo was removed.")).toBeVisible();
  });
});

test.describe("when an upload fails", () => {
  test.use(INTERCEPT);

  test("the expense is saved once, and only the missing photos are sent again", async ({ page }) => {
    const { group } = await flat(page);
    await page.goto(`/groups/${group.id}`);
    const form = await fillExpense(page, "Lamp");
    await form.getByLabel("Choose photos").setInputFiles([screenshot(), screenshot(), screenshot()]);
    await expect(form.getByRole("img", { name: "New photo 3" })).toBeVisible();
    let uploads = 0;
    // Only the second one gets through, and none at first of the second try.
    await page.route("**/photos/*", (route) => (route.request().method() !== "PUT" || ++uploads === 2 ? route.continue() : route.abort()));
    await form.getByRole("button", { name: "Save" }).click();
    const failed = page.getByRole("dialog", { name: "Photos not added" });
    await expect(failed.getByText("“Lamp” is saved, but not all of its photos are.")).toBeVisible();
    await expect(failed.getByText(/^2 photos may not have been added\. There was no answer\./)).toBeVisible();
    await expect(failed.getByRole("img")).toHaveCount(2);
    expect((await savedPhotos(group)).ids).toHaveLength(1);

    await failed.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => uploads).toBe(5);
    await expect(failed.getByText(/^2 photos may not have been added\. There was no answer\./)).toBeVisible();
    await page.unroute("**/photos/*");
    await failed.getByRole("button", { name: "Try again" }).click();
    await expect(failed).toBeHidden();
    expect((await savedPhotos(group)).ids).toHaveLength(3);
    const { activity } = await group.state();
    expect(activity.filter((a) => a.kind.startsWith("expense_")).map((a) => a.kind)).toEqual(["expense_added"]);
  });

  test("the same for one that's added later", async ({ page }) => {
    const { group } = await flat(page);
    await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Lamp" });
    await page.goto(`/groups/${group.id}`);
    await page.getByRole("button", { name: /Lamp/ }).click();
    const photos = page.getByRole("region", { name: "Photos" });
    await page.route("**/photos/*", (route) => route.abort());
    await photos.getByLabel("Choose photos").setInputFiles(screenshot());
    await expect(photos.getByText(/^1 photo may not have been added\. There was no answer\./)).toBeVisible();
    await page.unroute("**/photos/*");
    await photos.getByRole("button", { name: "Try again" }).click();
    await expect(photos.getByRole("button", { name: "Open photo 1 of 1" })).toBeVisible();
    await expect(photos.getByText(/been added/)).toHaveCount(0);
  });

  test("one whose answer got lost isn't there twice after trying again", async ({ page }) => {
    const { group } = await flat(page);
    await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben], description: "Lamp" });
    await page.goto(`/groups/${group.id}`);
    await page.getByRole("button", { name: /Lamp/ }).click();
    const photos = page.getByRole("region", { name: "Photos" });
    await page.route("**/photos/*", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await photos.getByLabel("Choose photos").setInputFiles(screenshot());
    await expect(photos.getByText(/^1 photo may not have been added\. There was no answer\./)).toBeVisible();
    expect((await savedPhotos(group)).ids).toHaveLength(1);
    await page.unrouteAll({ behavior: "wait" });
    await photos.getByRole("button", { name: "Try again" }).click();
    await expect(photos.getByRole("button", { name: "Open photo 1 of 1" })).toBeVisible();
    await expect(photos.getByText(/been added/)).toHaveCount(0);
    expect((await savedPhotos(group)).ids).toHaveLength(1);
  });
});
