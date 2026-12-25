import { isRate } from "../currency";
import { isDate } from "../dates";
import type { FoundRate } from "../types";
import { parseJson, readText } from "./answers";
import { testOrigin } from "./test-origin";

// Looks up exchange rates at Frankfurter (https://frankfurter.dev), which publishes what central banks do. It's free and takes no key. All it gets is two
// currencies and a day. What it says is only ever offered: whoever adds the expense can type another rate, and does without it if there's no answer.

const SERVICE = "https://api.frankfurter.dev";
/** In milliseconds. It usually takes half a second, and someone is waiting to go on. */
const TIME_LIMIT = 5000;
/** The most that's read of an answer, in bytes. A real one has about 70. */
const MAX_ANSWER = 2000;
/** On days without a new rate it's an earlier one, but never more than two weeks. */
const MAX_AGE_DAYS = 14;
/** It's only asked about days from then on. Expenses from before are rare, and the year of a date that's being typed starts out as 0002. */
const EARLIEST = "2000-01-01";

/** How often it can be asked in a day, in UTC, for one account and for everyone together. It's free for everybody, and anyone can sign up here. */
export const RATE_LIMITS = { account: 100, total: 2000 };
/** Counts a request before it's sent, or says which of the limits is reached. */
export type Claim = () => Promise<"ok" | "account" | "total">;

/** Why there's no rate: none is known (404), it can't be asked any more today (429), or not right now (503). */
export class NoRate extends Error {
  constructor(
    readonly status: 404 | 429 | 503,
    message: string,
  ) {
    super(message);
  }
}

const DAY = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/**
 * What was found, as long as this process runs. Rates of the past don't change, apart from tiny corrections. Today's can get newer, so it's asked for again
 * after an hour.
 */
const found = new Map<string, { answer: Promise<FoundRate>; until: number }>();
const MAX_KEPT = 1000;

/** Whether a rate that was looked up can be of this day. */
export const canBeFrom = (day: string) => day <= isoDay(Date.now()) && Date.parse(day) >= Date.parse(EARLIEST) - MAX_AGE_DAYS * DAY;

/** A number as plain decimal text, also a tiny one, which JavaScript writes like 5.03e-7. */
function decimalText(n: number): string {
  const [digits, exponent] = String(n).split("e-");
  return exponent ? `0.${"0".repeat(Number(exponent) - 1)}${digits.replace(".", "")}` : digits;
}

/** What an answer says, if it's one that was asked for and can be true. */
export function readAnswer(answer: unknown, from: string, to: string, day: string): FoundRate | null {
  const { base, quote, date, rate } = (answer ?? {}) as Record<string, unknown>;
  if (base !== from || quote !== to || typeof rate !== "number" || !isDate(date)) return null;
  if (date > day || Date.parse(date) < Date.parse(day) - MAX_AGE_DAYS * DAY) return null;
  const text = decimalText(rate);
  return isRate(text) ? { rate: text, date } : null;
}

/** The address of the service, or of the stand-in of the tests. */
function origin(): string | null {
  const test = testOrigin("RATES_TEST_ORIGIN", process.env);
  // Tests never get to the real one, also not if their stand-in isn't set up right.
  return test ?? (process.env.RATES_TEST_ORIGIN || process.env.NODE_ENV === "test" ? null : SERVICE);
}

async function ask(from: string, to: string, day: string, claim: Claim): Promise<FoundRate> {
  const unavailable = (why: string) => {
    console.error(`looking up an exchange rate failed: ${why}`);
    return new NoRate(503, "The exchange rate couldn't be looked up right now. You can type it.");
  };
  const service = origin();
  if (!service) throw unavailable("no stand-in for the tests");
  const claimed = await claim().catch((err) => {
    throw unavailable(`it couldn't be counted: ${err instanceof Error ? err.message : ""}`);
  });
  if (claimed === "account") throw new NoRate(429, `You've looked up ${RATE_LIMITS.account} exchange rates today, which is the most there can be. You can type it.`);
  if (claimed === "total") throw new NoRate(429, "No more exchange rates can be looked up in this app today. You can type it.");
  let status: number;
  let text: string | null;
  try {
    const res = await fetch(`${service}/v2/rate/${from}/${to}?date=${day}`, {
      headers: { accept: "application/json", "user-agent": "exchange-rate-lookup" },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(TIME_LIMIT),
    });
    status = res.status;
    text = await readText(res, MAX_ANSWER);
  } catch (err) {
    throw unavailable(err instanceof Error ? `${err.name} ${err.message}` : "");
  }
  // It doesn't know the currency, or has nothing for that day.
  if (status === 404 || status === 422) throw new NoRate(404, `There's no exchange rate for ${from} to look up on that day. You can type it.`);
  const answer = status === 200 ? readAnswer(parseJson(text), from, to, day) : null;
  if (!answer) throw unavailable(status === 200 ? "its answer can't be used" : `status ${status}`);
  return answer;
}

/** What one of a currency was in another on a day, or on the last one before it that has a rate. For a day to come it's the latest one. */
export async function findRate(from: string, to: string, date: string, claim: Claim): Promise<FoundRate> {
  if (date < EARLIEST) throw new NoRate(404, `Exchange rates from before ${EARLIEST.slice(0, 4)} aren't looked up. You can type it.`);
  const today = isoDay(Date.now());
  const day = date > today ? today : date;
  const key = `${from} ${to} ${day}`;
  const kept = found.get(key);
  if (kept && kept.until > Date.now())
    return kept.answer.catch((err) => {
      // Someone else asked for the same at that moment, and has reached their limit. This is for another account.
      if (err instanceof NoRate && err.status === 429) return findRate(from, to, date, claim);
      throw err;
    });
  const answer = ask(from, to, day, claim);
  found.delete(key);
  found.set(key, { answer, until: day === today ? Date.now() + DAY / 24 : Number.POSITIVE_INFINITY });
  if (found.size > MAX_KEPT) found.delete(found.keys().next().value!);
  // Whatever went wrong may be over the next time.
  answer.catch(() => found.get(key)?.answer === answer && found.delete(key));
  return answer;
}
