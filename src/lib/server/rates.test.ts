import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { type Claim, canBeFrom, findRate, readAnswer } from "./rates";

type Reply = { status?: number; json?: unknown; text?: string; location?: string };
let service: ReturnType<typeof Bun.serve>;
let replies: Reply[] = [];
let requests: { path: string; method: string; headers: Headers }[] = [];
const before = { ...process.env };
const silent = spyOn(console, "error").mockImplementation(() => {});

beforeAll(() => {
  service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      requests.push({ path: req.url.slice(new URL(req.url).origin.length), method: req.method, headers: req.headers });
      const { status = 200, json, text, location } = replies.shift() ?? { status: 418 };
      return new Response(text ?? JSON.stringify(json), { status, headers: location ? { location } : {} });
    },
  });
  Object.assign(process.env, { SUPABASE_URL: "http://127.0.0.1:54321", RATES_TEST_ORIGIN: service.url.origin });
});
afterAll(async () => {
  silent.mockRestore();
  await service.stop(true);
  for (const name of ["SUPABASE_URL", "RATES_TEST_ORIGIN"]) {
    if (before[name] === undefined) delete process.env[name];
    else process.env[name] = before[name];
  }
});

const good = { date: "2026-03-06", base: "THB", quote: "INR", rate: 2.7261 };
/** What comes of these replies. Every test has its own days, because answers are kept. */
async function find(list: Reply[], ...args: [from: string, to: string, date: string, claim?: Claim]) {
  replies = [...list];
  requests = [];
  const [from, to, date, claim = async () => "ok" as const] = args;
  return findRate(from, to, date, claim).then(
    (found): object => found,
    (err) => ({ status: err.status, message: err.message }),
  );
}

test("asks for two currencies and a day, and says nothing else", async () => {
  expect(await find([{ json: good }], "THB", "INR", "2026-03-06")).toEqual({ rate: "2.7261", date: "2026-03-06" });
  expect(requests.map((r) => [r.method, r.path])).toEqual([["GET", "/v2/rate/THB/INR?date=2026-03-06"]]);
  const { headers } = requests[0];
  expect(headers.get("user-agent")).toBe("exchange-rate-lookup");
  expect([...headers.keys()].filter((h) => !["accept", "accept-encoding", "connection", "host", "user-agent"].includes(h))).toEqual([]);
});

test("an answer is kept, also while it's on its way, but not a failure", async () => {
  const never: Claim = () => Promise.reject(new Error("counted"));
  const answer = { ...good, date: "2026-03-13" };
  const [one, two] = await Promise.all([find([{ json: answer }], "THB", "INR", "2026-03-13"), findRate("THB", "INR", "2026-03-13", never)]);
  expect(one).toEqual(two);
  expect(await findRate("THB", "INR", "2026-03-13", never)).toEqual({ rate: "2.7261", date: "2026-03-13" });
  expect(requests).toHaveLength(1);

  expect(await find([{ status: 500, text: "" }], "THB", "INR", "2026-03-20")).toMatchObject({ status: 503 });
  expect(await find([{ json: { ...good, date: "2026-03-20" } }], "THB", "INR", "2026-03-20")).toMatchObject({ rate: "2.7261" });
});

test("for a day to come it asks for today", async () => {
  const today = new Date().toISOString().slice(0, 10);
  expect(await find([{ json: { ...good, date: today } }], "THB", "INR", "2999-01-01")).toEqual({ rate: "2.7261", date: today });
  expect(requests[0].path).toEndWith(`?date=${today}`);
});

test("without a rate, or without an answer that can be used, it says so", async () => {
  const unavailable = { status: 503, message: "The exchange rate couldn't be looked up right now. You can type it." };
  const unknown = { status: 404, message: "There's no exchange rate for THB to look up on that day. You can type it." };
  const cases: [Reply, object][] = [
    [{ status: 404, json: { status: 404, message: "not found" } }, unknown],
    [{ status: 422, json: { status: 422, message: "invalid currency: THB" } }, unknown],
    [{ status: 429, text: "" }, unavailable],
    [{ status: 500, text: "<h1>Oops</h1>" }, unavailable],
    [{ status: 302, text: "", location: "https://example.com/" }, unavailable],
    [{ text: "" }, unavailable],
    [{ text: "<html>" }, unavailable],
    [{ json: [good] }, unavailable],
    [{ json: { error: "2.7261" } }, unavailable],
    // Longer than any real one, though it would be right.
    [{ json: { ...good, date: "2026-04-03", more: "x".repeat(3000) } }, unavailable],
  ];
  for (const [reply, result] of cases) {
    expect(await find([reply], "THB", "INR", "2026-04-03"), JSON.stringify(reply).slice(0, 80)).toEqual(result);
    // Neither a redirect nor an error is followed up.
    expect(requests).toHaveLength(1);
  }
});

test("it gives up on a service that takes too long", async () => {
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("too long", "TimeoutError")));
  expect(await find([{ json: good }], "THB", "INR", "2026-04-10")).toMatchObject({ status: 503 });
  expect(timeout).toHaveBeenCalledWith(5000);
  timeout.mockRestore();
});

test("nothing in an answer is taken for granted", () => {
  const read = (changes: object) => readAnswer({ ...good, ...changes }, "THB", "INR", "2026-03-08");
  // A Sunday, for which it can have the rate of the Friday before.
  expect(read({})).toEqual({ rate: "2.7261", date: "2026-03-06" });
  expect(read({ rate: 92.74 })?.rate).toBe("92.74");
  expect(read({ rate: 100 })?.rate).toBe("100");
  // JavaScript writes these as 5.03e-7 and 1e-7.
  expect(read({ rate: 0.000000503 })?.rate).toBe("0.000000503");
  expect(read({ rate: 0.0000001 })?.rate).toBe("0.0000001");
  for (const changes of [
    { base: "TRY" },
    { quote: "USD" },
    { base: undefined },
    { rate: "2.7261" },
    { rate: 0 },
    { rate: -2.7 },
    { rate: null },
    { rate: 1e7 },
    { rate: 1e22 },
    { rate: 1e-300 },
    { rate: [2.7] },
    { rate: Number.NaN },
    { date: "2026-03-09" },
    { date: "2026-02-01" },
    { date: "2026-02-30" },
    { date: "yesterday" },
    { date: 20260306 },
    { date: null },
  ])
    expect(read(changes), JSON.stringify(changes)).toBeNull();
  for (const answer of [null, undefined, "2.7261", 2.7261, []]) expect(readAnswer(answer, "THB", "INR", "2026-03-08")).toBeNull();
});

test("each request is counted before it's sent, and what's kept isn't", async () => {
  let claims = 0;
  const claim: Claim = async () => {
    claims++;
    expect(requests).toEqual([]);
    return "ok";
  };
  const answer = { ...good, date: "2026-05-01" };
  await find([{ json: answer }], "THB", "INR", "2026-05-01", claim);
  await find([], "THB", "INR", "2026-05-01", claim);
  expect(claims).toBe(1);
});

test("with a limit reached nothing is sent, and it says which one", async () => {
  expect(await find([], "THB", "INR", "2026-05-02", async () => "account")).toEqual({
    status: 429,
    message: "You've looked up 100 exchange rates today, which is the most there can be. You can type it.",
  });
  expect(await find([], "THB", "INR", "2026-05-02", async () => "total")).toEqual({
    status: 429,
    message: "No more exchange rates can be looked up in this app today. You can type it.",
  });
  // The database is away, for example.
  expect(await find([], "THB", "INR", "2026-05-02", () => Promise.reject(new Error("gone")))).toMatchObject({ status: 503 });
  expect(requests).toEqual([]);
});

test("someone who's reached theirs doesn't take the answer from others who ask at the same moment", async () => {
  replies = [{ json: { ...good, date: "2026-05-03" } }];
  requests = [];
  const ask = (claim: Awaited<ReturnType<Claim>>) => findRate("THB", "INR", "2026-05-03", async () => claim).then(({ rate }) => rate, (err) => err.status); // biome-ignore format: short
  expect(await Promise.all([ask("account"), ask("ok"), ask("ok")])).toEqual([429, "2.7261", "2.7261"]);
  expect(requests).toHaveLength(1);
});

test("days from before 2000 aren't asked for", async () => {
  const never: Claim = () => Promise.reject(new Error("counted"));
  for (const day of ["0002-01-01", "0202-06-30", "1999-12-31"])
    expect(await find([], "THB", "INR", day, never)).toEqual({ status: 404, message: "Exchange rates from before 2000 aren't looked up. You can type it." });
  expect(requests).toEqual([]);
  expect(await find([{ json: { ...good, date: "1999-12-30" } }], "THB", "INR", "2000-01-01")).toEqual({ rate: "2.7261", date: "1999-12-30" });
});

test("a rate can only be of a day that it can have been looked up for", () => {
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  expect(["1999-12-18", "2020-02-29", day(0)].filter((d) => !canBeFrom(d))).toEqual([]);
  expect(["0001-01-01", "1999-12-17", day(1), "2199-01-01"].filter(canBeFrom)).toEqual([]);
});

test("a test never gets to the real service", async () => {
  // Not even if this fails.
  const real = spyOn(globalThis, "fetch").mockRejectedValue(new Error("refused"));
  const { RATES_TEST_ORIGIN } = process.env;
  for (const origin of [undefined, "", "not an address", "https://example.com"]) {
    if (origin === undefined) delete process.env.RATES_TEST_ORIGIN;
    else process.env.RATES_TEST_ORIGIN = origin;
    expect(await find([], "THB", "INR", "2026-04-17")).toMatchObject({ status: 503 });
  }
  // What the browser tests run is a real build, where only the variable says that it's a test.
  Object.assign(process.env, { NODE_ENV: "production", RATES_TEST_ORIGIN: "https://example.com" });
  expect(await find([], "THB", "INR", "2026-04-17")).toMatchObject({ status: 503 });
  Object.assign(process.env, { NODE_ENV: before.NODE_ENV, RATES_TEST_ORIGIN });
  expect(real).not.toHaveBeenCalled();
  real.mockRestore();
});
