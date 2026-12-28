import { readFile } from "node:fs/promises";
import { expect, signInAs, test } from "../support/browser";
import { newGroup, newUser } from "../support/fixtures";

test("download the group as a spreadsheet, without leaving a copy in the browser", async ({ page }) => {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "गोवा", people: ["Ben"] });
  await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Anna, group.people.Ben], description: "Beach house" });
  await signInAs(page, anna);
  await page.goto(`/groups/${group.id}#settings`);
  // Once the service worker has taken over, every request goes past it.
  await page.waitForFunction(() => navigator.serviceWorker.controller);

  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("गोवा expenses.csv");
  const file = await readFile(await download.path());
  expect([...file.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(file.toString()).toContain("Beach house");

  // The address opened by itself is a page load, which the service worker does keep copies of elsewhere.
  const again = page.waitForEvent("download");
  await page.evaluate((path) => window.location.assign(path), group.path("/export"));
  await again;

  const cached = await page.evaluate(async () => {
    const entries = await Promise.all((await caches.keys()).map(async (key) => (await caches.open(key)).keys()));
    return entries.flat().map((r) => new URL(r.url).pathname);
  });
  expect(cached).toContain("/offline");
  expect(cached.filter((path) => path.startsWith("/api/"))).toEqual([]);
});
