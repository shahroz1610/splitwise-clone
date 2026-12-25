import { afterAll, beforeAll, expect, test } from "bun:test";
import { askAboutReceipt, type Failure, requestBody } from "./openrouter";

const ANSWER = { photo: "one_receipt", merchant: null, date_printed: null, date: null, currency: null, lines: [], total: null };
const said = (content: unknown, choice: object = {}) => ({ choices: [{ finish_reason: "stop", message: { content }, ...choice }], usage: { cost: 0.001 } });
const good = said(JSON.stringify(ANSWER));
const PHOTO = { type: "image/jpeg", bytes: new Uint8Array([1, 2, 3]), width: 1, height: 1 } as const;

type Reply = { status?: number; json?: unknown; text?: string; location?: string; hangs?: boolean };
let service: ReturnType<typeof Bun.serve>;
let replies: Reply[] = [];
let requests: { headers: Headers; body: unknown }[] = [];
const before = { ...process.env };

beforeAll(() => {
  service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      requests.push({ headers: req.headers, body: await req.json().catch(() => null) });
      const { status = 200, json, text, location, hangs } = replies.shift() ?? { status: 418 };
      if (hangs) await Bun.sleep(2000);
      return new Response(text ?? JSON.stringify(json), { status, headers: location ? { location } : {} });
    },
  });
  Object.assign(process.env, { SUPABASE_URL: "http://127.0.0.1:54321", OPENROUTER_TEST_ORIGIN: service.url.origin });
});
afterAll(async () => {
  await service.stop(true);
  for (const name of ["SUPABASE_URL", "OPENROUTER_TEST_ORIGIN"]) {
    if (before[name] === undefined) delete process.env[name];
    else process.env[name] = before[name];
  }
});

/** What comes of these replies, how often it was sent, and how often that was counted. */
async function ask(list: Reply[], options: Partial<Parameters<typeof askAboutReceipt>[2]> = {}) {
  replies = [...list];
  requests = [];
  let claims = 0;
  const reading = await askAboutReceipt(PHOTO, "the-key", {
    claim: async () => {
      claims++;
      return null;
    },
    ...options,
  });
  return { reading, reason: "failure" in reading ? reading.failure.reason : null, sent: requests.length, claims };
}

test("sends the photo and the instructions, only to companies that keep nothing, and nothing else", async () => {
  const { reading, sent } = await ask([{ json: good }]);
  expect(reading).toEqual({ answer: ANSWER, cost: 0.001 } as unknown as typeof reading);
  expect(sent).toBe(1);
  const [{ headers, body }] = requests;
  expect(headers.get("authorization")).toBe("Bearer the-key");
  for (const name of ["http-referer", "referer", "origin", "x-title", "x-openrouter-title", "x-openrouter-categories", "cookie"]) expect(headers.get(name)).toBeNull();
  expect(body).toEqual(JSON.parse(JSON.stringify(requestBody(PHOTO))));
  expect(body).toMatchObject({
    model: "deepseek/deepseek-v4.1-flash-1214",
    provider: { zdr: true, data_collection: "deny", require_parameters: true },
    response_format: { type: "json_schema", json_schema: { strict: true } },
  });
  expect(Object.keys(body as object).sort()).toEqual(["max_tokens", "messages", "model", "provider", "reasoning", "response_format", "temperature"]);
  const { messages, max_tokens } = body as ReturnType<typeof requestBody>;
  expect(max_tokens).toBeLessThanOrEqual(10_000);
  expect(messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/jpeg;base64,AQID" } });
});

const failed = (code: number, metadata?: object, message = "No.") => ({ status: code, json: { error: { code, message, metadata } } });
test.each([
  ["a wrong key", failed(401), "setup"],
  ["no credit", failed(402, { limit_source: "openrouter_credits" }), "setup"],
  ["too much at once for the credit", failed(402, { limit_source: "openrouter_in_flight_budget" }), "busy"],
  ["a key that may not", failed(403), "setup"],
  ["a filter", failed(403, { error_type: "content_policy_violation" }), "refused"],
  ["a photo it can't open", failed(400, { error_type: "invalid_image" }), "refused"],
  ["a request it doesn't take", failed(400), "setup"],
  ["a photo that's too big for it", failed(413, { error_type: "payload_too_large" }), "refused"],
  ["a photo it can't use", failed(422, { error_type: "unprocessable" }), "refused"],
  ["more than the model can take", failed(400, { error_type: "context_length_exceeded" }), "too_long"],
  ["an answer without an end", { text: `{"choices":[],"x":"${"x".repeat(1_100_000)}"}` }, "invalid"],
  ["an error without an end", { status: 502, text: "x".repeat(1_100_000) }, "unavailable"],
  ["no company that keeps nothing", failed(404), "no_host"],
  ["none that supports everything", failed(503), "no_host"],
  ["rate limits", failed(429), "busy"],
  ["an overloaded company", failed(503, { error_type: "provider_overloaded" }), "busy"],
  ["a slow company", failed(504, { error_type: "timeout" }), "timeout"],
  ["a problem of theirs", failed(502), "unavailable"],
  ["an error page", { status: 500, text: "<html>" }, "unavailable"],
  ["another address", { status: 307, location: "/elsewhere" }, "unavailable"],
  ["an error halfway", { json: { error: { code: 429, message: "No." } } }, "busy"],
  ["an error next to an answer", { json: { choices: [{ finish_reason: "error", error: { code: 502 }, message: { content: "{" } }] } }, "unavailable"],
  ["a refusal", { json: said(null, { finish_reason: "content_filter" }) }, "refused"],
  ["an answer that's cut off", { json: said('{"photo":', { finish_reason: "length" }) }, "too_long"],
] as [string, Reply, Failure["reason"]][])("%s is only tried once", async (_name, reply, reason) => {
  expect(await ask([reply, { json: good }])).toMatchObject({ reason, sent: 1, claims: 1 });
});

test("an answer that can't be used gets one more try, and that counts too", async () => {
  for (const bad of [said("Sorry"), said('{"photo":"one_receipt"}'), said(null), {}, { choices: [] }]) {
    expect(await ask([{ json: bad }, { json: good }])).toMatchObject({ reason: null, sent: 2, claims: 2 });
  }
  const { reading, ...rest } = await ask([{ json: said("Sorry") }, { json: said("Sorry") }, { json: good }]);
  expect([rest, reading.cost]).toEqual([{ reason: "invalid", sent: 2, claims: 2 }, 0.002]);
  expect(JSON.stringify(reading)).not.toContain("Sorry");
});

test("nothing is sent once there are none left", async () => {
  const limit = { reason: "limit", detail: "account" } as const;
  expect(await ask([{ json: good }], { claim: async () => limit })).toMatchObject({ reason: "limit", sent: 0 });
  let left = 1;
  const claim = async () => (left-- > 0 ? null : limit);
  expect(await ask([{ json: said("Sorry") }, { json: good }], { claim })).toMatchObject({ reason: "invalid", sent: 1 });
});

test("it gives up in time, and at once if nobody is waiting any more", async () => {
  const started = performance.now();
  expect(await ask([{ hangs: true }], { timeLimit: 100 })).toMatchObject({ reason: "timeout", sent: 1 });
  const cancelled = AbortSignal.timeout(100);
  await expect(ask([{ hangs: true }], { cancelled })).rejects.toThrow();
  await expect(ask([{ json: good }], { cancelled })).rejects.toThrow();
  expect(requests).toHaveLength(0);
  expect(performance.now() - started).toBeLessThan(1500);
});

test("a service that can't be reached", async () => {
  const origin = process.env.OPENROUTER_TEST_ORIGIN;
  process.env.OPENROUTER_TEST_ORIGIN = "http://127.0.0.1:1";
  expect(await ask([])).toMatchObject({ reason: "unavailable", sent: 0 });
  process.env.OPENROUTER_TEST_ORIGIN = origin;
});
