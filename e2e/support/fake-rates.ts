import { RATES_PORT, RATES_URL } from "./app";

/** What a request gets back. Without a status it's this rate, of the day that was asked for unless there's another one. */
export type FakeRate = { rate: number; date?: string } | { status: number; body?: string } | { body: string };

/** What one of these is in the others, unless a test says otherwise. */
const IN_USD: Record<string, number> = { USD: 1, EUR: 1.25, GBP: 1.5, INR: 0.0125, THB: 0.03125, JPY: 0.00625, VND: 0.00005, KWD: 3.25 };
const HEADERS = ["accept", "accept-encoding", "connection", "host", "user-agent"];

/**
 * A stand-in for Frankfurter. It knows a few currencies, always at the same rate: PUT /replies/THB/INR/2026-01-31 says what comes back for those and that day
 * instead, in order, and the last one from then on. GET there returns how often it was asked. It refuses what the real one mustn't get. The app keeps answers,
 * so every test has its own days. It only uses this while its database is local, see src/lib/server/test-origin.ts.
 */
export function startFakeRates() {
  const replies = new Map<string, FakeRate[]>();
  const requests = new Map<string, number>();
  return Bun.serve({
    port: RATES_PORT,
    hostname: "localhost",
    async fetch(req) {
      const { pathname, search, searchParams } = new URL(req.url);
      if (pathname.startsWith("/replies/")) {
        const key = pathname.slice("/replies/".length);
        if (req.method === "PUT") replies.set(key, (await req.json()) as FakeRate[]);
        return Response.json(requests.get(key) ?? 0);
      }
      const [, base, quote] = /^\/v2\/rate\/([A-Z]{3})\/([A-Z]{3})$/.exec(pathname) ?? [];
      const day = searchParams.get("date") ?? "";
      const extra = [...req.headers.keys()].filter((h) => !HEADERS.includes(h));
      if (req.method !== "GET" || !base || !/^\?date=\d{4}-\d{2}-\d{2}$/.test(search) || extra.length || req.headers.get("user-agent") !== "exchange-rate-lookup")
        return Response.json({ status: 400, message: `not what it takes: ${pathname}${search} ${extra}` }, { status: 400 });
      const key = `${base}/${quote}/${day}`;
      requests.set(key, (requests.get(key) ?? 0) + 1);
      const list = replies.get(key);
      const reply = list && (list.length > 1 ? list.shift() : list[0]);
      if (reply && !("rate" in reply)) return new Response(reply.body ?? "", { status: "status" in reply ? reply.status : 200 });
      const rate = reply?.rate ?? IN_USD[base] / IN_USD[quote];
      if (Number.isNaN(rate)) return Response.json({ status: 422, message: `invalid currency: ${base}` }, { status: 422 });
      return Response.json({ date: reply?.date ?? day, base, quote, rate });
    },
  });
}

const replyUrl = (from: string, to: string, day: string) => `${RATES_URL}/replies/${from}/${to}/${day}`;

/** What the stand-in says from now on about a currency in another on a day. */
export async function setRate(from: string, to: string, day: string, ...replies: FakeRate[]) {
  await fetch(replyUrl(from, to, day), { method: "PUT", body: JSON.stringify(replies) });
}

/** How often the app asked it for that. */
export const timesAsked = async (from: string, to: string, day: string) => (await (await fetch(replyUrl(from, to, day))).json()) as number;
