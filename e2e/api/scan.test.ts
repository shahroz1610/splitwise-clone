import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../scripts/local-stack";
import { MAX_PHOTO_BYTES } from "../../src/lib/photos";
import { BASE_URL, OPENROUTER_KEY, URL_WITHOUT_KEY } from "../support/app";
import { groupRows, sql, userId } from "../support/database";
import type { FakeReply } from "../support/fake-openrouter";
import { NO_SUCH_ID, newGroup, newUser } from "../support/fixtures";
import { EXIF, JPEG, PNG, pngChunk, SECRET, withChunks, withSegments } from "../support/images";
import { DINNER, photoOf, receipt } from "../support/receipts";

const file = (bytes: Uint8Array, type = "image/png") => new Blob([new Uint8Array(bytes)], { type });

async function flat(currency = "EUR") {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { name: "Secret Flat", currency, people: ["Ben"] });
  const scan = (body: unknown) => anna.send("POST", group.path("/scan"), body);
  const used = async () => ((await sql`select count from scans where user_id = ${await userId(anna.email)}`)[0]?.count ?? 0) as number;
  /** Scan a photo that gets these answers. */
  const scanOf = async (...replies: FakeReply[]) => {
    const photo = await photoOf(...replies);
    const reply = await scan(file(photo.png));
    return { ...reply, sent: (await photo.requests()).length };
  };
  return { anna, group, scan, used, scanOf };
}

describe("reading a receipt", () => {
  test("gives the items to review, and saves nothing", async () => {
    const { group, scan, used } = await flat();
    const before = await groupRows(group.id);
    const photo = await photoOf(DINNER);
    const { status, data, headers } = await scan(file(photo.png));
    expect([status, headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(data).toEqual({
      description: "Trattoria Roma",
      date: "2026-03-14",
      items: [
        { name: "Pasta", amount_cents: 1250 },
        { name: "2 × Wine", amount_cents: 1800 },
      ],
      tax_cents: 0,
      tip_cents: 300,
      discount_cents: 0,
      total_cents: 3350,
      total_doubtful: false,
      notes: [],
    });
    expect(await groupRows(group.id)).toEqual(before);
    expect(await used()).toBe(1);
  });

  test("sends nothing about the group or whoever asks, and not where the photo was taken", async () => {
    const { anna, group, scan } = await flat();
    const photo = await photoOf(DINNER);
    // The fake service refuses anything but the picture, the model, the rules for companies and what's always the same.
    expect((await scan(file(withChunks(photo.png, pngChunk("tEXt", `Location\0${SECRET}`))))).status).toBe(200);
    const [request] = await photo.requests();
    expect(request.problems).toEqual([]);
    const sent = JSON.stringify(request);
    for (const secret of [group.id, "Secret Flat", "Anna", "Ben", anna.email, await userId(anna.email), "EUR", SECRET]) expect(sent).not.toContain(secret);
    expect(sent).toContain('zdr\\":true');
  });

  test("works with a photo that an expense has, but only with one of the group", async () => {
    const { anna, group, scan, used } = await flat();
    const other = await flat();
    const add = async (g: typeof group, user: typeof anna, png: Uint8Array) => {
      const expense_id = await g.addExpense({ paidBy: g.people.Anna, among: [g.people.Ben] });
      const photo_id: string = (await user.must("PUT", g.path(`/expenses/${expense_id}/photos/${crypto.randomUUID()}`), file(png))).id;
      return { expense_id, photo_id };
    };
    const photo = await photoOf(DINNER);
    const mine = await add(group, anna, photo.png);
    const theirs = await add(other.group, other.anna, PNG);
    expect((await scan(mine)).data).toMatchObject({ total_cents: 3350 });
    expect((await photo.requests()).map((r) => r.problems)).toEqual([[]]);
    for (const ids of [
      theirs,
      { ...mine, expense_id: theirs.expense_id },
      { ...mine, photo_id: theirs.photo_id },
      { photo_id: null },
      { ...mine, photo_id: NO_SUCH_ID },
      { ...mine, expense_id: "../x" },
    ]) {
      expect(await scan(ids)).toMatchObject({ status: 404, data: { error: "Photo not found." } });
    }
    await anna.must("DELETE", group.path(`/expenses/${mine.expense_id}`));
    expect((await scan(mine)).status).toBe(404);
    expect(await used()).toBe(1);
  });

  test("only takes real photos, as when adding one, and doesn't count others", async () => {
    const { scan, used } = await flat();
    const wide = Buffer.from(PNG);
    wide.writeUInt32BE(9000, 16);
    for (const [body, status] of [
      [file(Buffer.from("<svg/>"), "image/svg+xml"), 415],
      [file(Buffer.from("not a photo")), 415],
      [file(PNG.subarray(0, 60)), 415],
      [file(new Uint8Array()), 415],
      [file(PNG, "text/plain"), 415],
      [{}, 415],
      [file(wide), 413],
      [file(new Uint8Array(MAX_PHOTO_BYTES + 1)), 413],
    ] as const)
      expect((await scan(body)).status).toBe(status);
    expect(await used()).toBe(0);
    // A JPEG with everything a phone writes into it is fine. The fake service only knows other photos.
    await scan(file(withSegments(JPEG, EXIF), "image/jpeg"));
    expect(await used()).toBe(1);
  });

  test("says why there's nothing to fill in", async () => {
    const { scanOf } = await flat();
    for (const [answer, message] of [
      [receipt([], null, { photo: "not_a_receipt" }), "There's no receipt in this photo."],
      [receipt([["item", "Tea", "2.50"]], "2.50", { currency: "$" }), "This receipt is in $, and this group is in EUR. Nothing is filled in, because amounts aren't converted."],
      [receipt([["item", "Shoes", "-50,00"]], "-50,00"), "This is a receipt for a refund. Add it as Money back instead, which can't be split by item."],
    ] as const)
      expect(await scanOf(answer)).toMatchObject({ status: 422, data: { error: message }, sent: 1 });
  });
});

describe("a receipt in another currency", () => {
  const THAI = receipt([["item", "Curry", "180.00"], ["item", "Beer", "120.00"]], "300.00", { currency: "฿" }); // biome-ignore format: short

  /** Scan with the form in this currency. */
  async function form(currency: string) {
    const { anna, group } = await flat("INR");
    return async (answer: FakeReply) => {
      const photo = await photoOf(answer);
      const reply = await anna.send("POST", group.path(`/scan?currency=${currency}`), file(photo.png));
      return { ...reply, sent: (await photo.requests()).length };
    };
  }

  test("is read in that one, for someone to confirm, and only once", async () => {
    const scan = await form("INR");
    const { status, data, sent } = await scan(THAI);
    expect([status, sent]).toEqual([200, 1]);
    expect(data).toEqual({ printed: "฿", choices: [{ currency: "THB", scan: expect.objectContaining({ total_cents: 30_000 }) }] });
    // Read in each that "$" can be, because dates and amounts can mean something else there.
    const dollars = await scan(receipt([["item", "Tea", "2.50"]], "2.50", { currency: "$" }));
    expect(dollars.data.choices.map((c: { currency: string }) => c.currency)).toEqual(["USD", "CAD", "AUD", "SGD", "HKD", "NZD", "TWD", "MXN"]);
    // What's wrong with it otherwise is still said.
    expect(await scan(receipt([], null, { photo: "not_a_receipt", currency: "฿" }))).toMatchObject({ status: 422, data: { error: "There's no receipt in this photo." } });
    expect(await scan(receipt([["item", "Tea", "2.50"]], "2.50", { currency: "XYZ" }))).toMatchObject({
      status: 422,
      data: { error: expect.stringContaining("This receipt is in XYZ") },
    });
  });

  test("is filled in straight away if the form has that currency already", async () => {
    const scan = await form("THB");
    expect(await scan(THAI)).toMatchObject({ status: 200, data: { items: [{ amount_cents: 18_000 }, { amount_cents: 12_000 }], total_cents: 30_000 } });
    expect((await scan(receipt([["item", "Tea", "20.00"]], "20.00", { currency: "₹" }))).data.choices).toMatchObject([{ currency: "INR", scan: { total_cents: 2000 } }]);
  });

  test("one that can't be chosen is refused before anything is sent", async () => {
    const scan = await form("XXX");
    expect(await scan(THAI)).toMatchObject({ status: 400, sent: 0 });
  });
});

describe("when the service has a problem", () => {
  const error = (status: number, message = "Not today.") => ({ status, body: { error: { code: status, message } } });
  /** What the app printed so far. */
  const log = () => readFileSync(join(ROOT, "e2e/.output/server.log"), "utf8");

  test.each([
    [401, 502, "isn't set up right"],
    [402, 502, "isn't set up right"],
    [404, 503, "No service that reads receipts without keeping them"],
    [429, 503, "is busy"],
    [502, 502, "can't be reached or has a problem"],
  ])("%i is explained, tried once, and never shows the key", async (code, status, message) => {
    const { scanOf } = await flat();
    const mark = crypto.randomUUID();
    const reply = await scanOf(error(code, `${mark} for ${OPENROUTER_KEY}`), DINNER);
    expect([reply.status, reply.sent]).toEqual([status, 1]);
    expect(reply.data.error).toContain(message);
    // What it says is only for whoever runs the app.
    expect(reply.text).not.toContain(mark);
    expect(log()).toContain(`${mark} for <key>`);
    for (const text of [reply.text, JSON.stringify([...reply.headers]), log()]) expect(text).not.toContain(OPENROUTER_KEY);
  });

  test("an answer that can't be used is asked for once more, which counts", async () => {
    const { scanOf, used } = await flat();
    expect(await scanOf({ content: "Sorry." }, DINNER)).toMatchObject({ status: 200, sent: 2 });
    expect(await used()).toBe(2);
    expect(await scanOf({ content: "Private words" }, { content: '{"lines":[]}' }, DINNER)).toMatchObject({ status: 502, sent: 2 });
    expect(await used()).toBe(4);
    expect(await scanOf({ content: "{", finish_reason: "length" }, DINNER)).toMatchObject({ status: 422, sent: 1 });
    expect(log()).not.toContain("Private words");
  });

  // Where the server can tell, so not on Vercel with the Bun runtime. It counts either way, because that's done before anything is sent.
  test("cancelling stops the request, and still counts", async () => {
    const { anna, group, used } = await flat();
    const photo = await photoOf({ hangs: true });
    const asking = new AbortController();
    const cookie = [...anna.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const reply = fetch(BASE_URL + group.path("/scan"), { method: "POST", headers: { cookie, "content-type": "image/png" }, body: file(photo.png), signal: asking.signal });
    const until = async (done: (r: Awaited<ReturnType<typeof photo.requests>>) => boolean) => {
      for (const deadline = Date.now() + 5000; Date.now() < deadline; await Bun.sleep(20)) if (done(await photo.requests())) return true;
      return false;
    };
    expect(await until((r) => r.length === 1)).toBe(true);
    asking.abort();
    await expect(reply).rejects.toThrow();
    expect(await until((r) => r[0].cancelled)).toBe(true);
    expect(await used()).toBe(1);
  });
});

test("an account has 30 a day, however many it asks for at once, and others still have theirs", async () => {
  const [{ scan, used }, other] = await Promise.all([flat(), flat()]);
  const photo = await photoOf(...Array.from({ length: 40 }, () => DINNER));
  const replies = await Promise.all(Array.from({ length: 40 }, () => scan(file(photo.png))));
  expect(replies.filter((r) => r.status === 200)).toHaveLength(30);
  const refused = replies.filter((r) => r.status !== 200);
  for (const r of refused)
    expect([r.status, r.data.error]).toEqual([429, "You've scanned 30 receipts today, which is the most there can be. Enter the items yourself, or try again tomorrow."]);
  expect([await used(), (await photo.requests()).length]).toEqual([30, 30]);
  expect((await other.scanOf(DINNER)).status).toBe(200);
});

test("without a key there's no scanning, and nothing says there could be", async () => {
  const { anna, group } = await flat();
  expect((await group.state()).viewer.scan).toBe(true);
  const headers = { cookie: [...anna.cookies].map(([name, value]) => `${name}=${value}`).join("; ") };
  const state = await (await fetch(URL_WITHOUT_KEY + group.path("/state"), { headers })).json();
  expect(state.viewer).toMatchObject({ member_id: group.people.Anna, scan: false });
  const photo = await photoOf(DINNER);
  const res = await fetch(URL_WITHOUT_KEY + group.path("/scan"), { method: "POST", headers: { ...headers, "content-type": "image/png" }, body: file(photo.png) });
  expect([res.status, await res.json()]).toEqual([404, { error: "Reading receipts isn't set up for this app." }]);
  expect(await photo.requests()).toEqual([]);
});
