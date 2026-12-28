import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { Waiting } from "./kept";

/** Stands in for the storage, with the same rules. kept.test.ts is about the real one. */
let stored: Waiting[] = [];
const realKept = { ...(await import("./kept")) };
mock.module("./kept", () => ({
  ...realKept,
  waitingOf: async (account: string) => stored.filter((w) => w.account === account).map((w) => ({ ...w })),
  changeWaiting: async ({ id, version }: Waiting, change: Partial<Waiting> | null) => {
    const item = stored.find((w) => w.id === id && w.version === version);
    if (!item) return null;
    if (change) Object.assign(item, change);
    else stored = stored.filter((w) => w !== item);
    return { ...item };
  },
}));
const { sendWaiting } = await import("./send-waiting");

type Reply = Response | Error;
const json = (status: number, body: unknown) => Response.json(body, { status });
/** What was sent, by the name of the expense, and how the server answers. */
let sent: { name: string; body: Record<string, unknown> }[] = [];
let answers: Record<string, () => Reply | Promise<Reply>> = {};
let groups: () => Reply = () => json(200, { viewer: { account: "anna" }, groups: [{ id: "g1" }] });
const realFetch = globalThis.fetch;

beforeEach(() => {
  [stored, sent, answers] = [[], [], {}];
  groups = () => json(200, { viewer: { account: "anna" }, groups: [{ id: "g1" }] });
  globalThis.fetch = (async (path: string, init: RequestInit) => {
    if (path === "/api/groups") {
      const reply = groups();
      if (reply instanceof Error) throw reply;
      return reply;
    }
    const body = JSON.parse(init.body as string);
    sent.push({ name: body.description, body });
    const reply = await (answers[body.description]?.() ?? json(200, { id: `saved-${body.description}` }));
    if (reply instanceof Error) throw reply;
    return reply;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function add(name: string, more: Partial<Waiting> = {}) {
  const item = {
    id: `id-${name}`,
    version: "1",
    account: "anna",
    group: "g1",
    group_name: "Flat",
    currency: "USD",
    at: 1,
    tried: false,
    insisted: false,
    refused: null,
    problem: null,
  };
  stored.push({ ...item, input: { description: name } as Waiting["input"], ...more });
}
const names = () => sent.map((s) => s.name);
const left = () => stored.map((w) => w.input.description);

test("sends each once, in order, with who added it, and says which groups got something", async () => {
  add("a");
  add("b", { group: "g2", insisted: true });
  add("bens", { account: "ben" });
  expect(await sendWaiting("anna")).toEqual(new Set(["g1", "g2"]));
  expect(sent.map((s) => s.body.sent)).toEqual([
    { id: "id-a", account: "anna", currency: "USD", waited: true },
    { id: "id-b", account: "anna", currency: "USD", waited: false },
  ]);
  expect(left()).toEqual(["bens"]);
});

test("without an answer it stays, marked as tried, and the others aren't tried", async () => {
  add("a");
  add("b");
  answers.a = () => new TypeError("Failed to fetch");
  expect(await sendWaiting("anna")).toEqual(new Set());
  expect(names()).toEqual(["a"]);
  expect(stored).toMatchObject([{ tried: true, refused: null, problem: null }, { tried: false }]);
  delete answers.a;
  await sendWaiting("anna");
  expect(sent.map((s) => (s.body.sent as { id: string }).id)).toEqual(["id-a", "id-a", "id-b"]);
  expect(left()).toEqual([]);
});

test.each([
  ["a page of a Wi-Fi that wants a sign-in", () => new Response("<html>", { status: 200 })],
  ["an answer that isn't from this app", () => json(200, { ok: true })],
  ["nobody signed in", () => json(401, { error: "Sign in" })],
  ["someone else signed in", () => json(409, { error: "Someone else", code: "other_account" })],
])("%s stops it, without a word about the expense", async (_name, answer) => {
  add("a");
  add("b");
  answers.a = answer;
  await sendWaiting("anna");
  expect(names()).toEqual(["a"]);
  expect(stored).toMatchObject([
    { refused: null, problem: null },
    { refused: null, tried: false },
  ]);
});

test("a refused one says why, isn't sent again, and doesn't hold up the others", async () => {
  add("a");
  add("b");
  answers.a = () => json(409, { error: "Ben is no longer in the group." });
  await sendWaiting("anna");
  await sendWaiting("anna");
  expect(names()).toEqual(["a", "b"]);
  expect(stored).toMatchObject([{ refused: { message: "Ben is no longer in the group." } }]);
});

test("one that an earlier try saved with something else in it keeps which that is", async () => {
  add("a");
  answers.a = () => json(409, { error: "Saved after all", code: "already_added", id: "e1", seen: "2026" });
  await sendWaiting("anna");
  expect(stored).toMatchObject([{ refused: { code: "already_added", saved: "e1", seen: "2026" } }]);
});

test.each([
  ["a page", () => new Response("<h1>Blocked</h1>", { status: 403, headers: { "content-type": "text/html" } })],
  ["JSON of something else", () => json(400, { message: "Blocked" })],
])("a refusal that isn't from this app, but %s, doesn't count as one, and the others go on", async (_name, answer) => {
  add("a");
  add("b");
  answers.a = answer;
  await sendWaiting("anna");
  expect(stored).toMatchObject([{ refused: null, problem: expect.any(String) }]);
  expect(names()).toEqual(["a", "b"]);
  delete answers.a;
  await sendWaiting("anna");
  expect(left()).toEqual([]);
});

test.each([500, 503, 408, 429])("a %i is tried again the next time, and the others go on", async (status) => {
  add("a");
  add("b");
  answers.a = () => json(status, { error: "Not now." });
  await sendWaiting("anna");
  expect(stored).toMatchObject([{ refused: null, problem: "Not now." }]);
  expect(names()).toEqual(["a", "b"]);
  delete answers.a;
  await sendWaiting("anna");
  expect(left()).toEqual([]);
});

test("a group that's gone is only believed if the same account is still signed in", async () => {
  const notFound = () => json(404, { error: "Group not found." });
  add("a", { group: "gone" });
  answers.a = notFound;
  for (const reply of [json(200, { viewer: { account: "ben" }, groups: [] }), json(401, { error: "Sign in" }), new TypeError("Failed to fetch")]) {
    groups = () => reply;
    await sendWaiting("anna");
    expect(stored).toMatchObject([{ refused: null }]);
  }
  groups = () => json(200, { viewer: { account: "anna" }, groups: [{ id: "g1" }] });
  await sendWaiting("anna");
  expect(stored).toMatchObject([{ refused: { code: "no_group" } }]);
});

test("one that's corrected while it's on its way stays", async () => {
  add("a");
  answers.a = () => {
    Object.assign(stored[0], { version: "2", input: { description: "a2" } });
    return json(200, { id: "e1" });
  };
  await sendWaiting("anna");
  expect(left()).toEqual(["a2"]);
});

test("twice at once sends once", async () => {
  add("a");
  await Promise.all([sendWaiting("anna"), sendWaiting("anna")]);
  expect(names()).toEqual(["a"]);
});
