import { describe, expect, test } from "bun:test";
import { billError, billTotal, splitBill } from "./bill";
import { readAmount } from "./calculator";
import {
  convert,
  convertBill,
  convertParts,
  currencyChoices,
  decimalsOf,
  formatOriginal,
  isRate,
  originalError,
  PAID_IN,
  rateFor,
  readRate,
  unitOf,
  unitToInput,
} from "./currency";
import { CURRENCIES, MAX_CENTS } from "./money";
import type { Bill } from "./types";

/** As in splits.test.ts. */
function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}
const next = random(7);
const upTo = (n: number) => Math.floor(next() * n);
const pick = <T>(list: T[]) => list[upTo(list.length)];
/** A rate with up to 14 decimals, between tiny and a few thousand. */
function anyRate(): string {
  const digits = String(1 + upTo(10 ** (1 + upTo(9))));
  const places = upTo(15);
  const text = digits.padStart(places + 1, "0");
  return readRate(places ? `${text.slice(0, -places)}.${text.slice(-places)}` : text).rate ?? anyRate();
}

const [TWO, TEN] = [2, 10].map(BigInt);

test("converting is exact and rounds once, half up, to the smallest unit of the group's currency", () => {
  for (let i = 0; i < 20_000; i++) {
    const [currency, to, rate] = [pick(PAID_IN), pick(CURRENCIES), anyRate()];
    const amount = 1 + upTo(10 ** (1 + upTo(11)));
    const result = convert({ amount, currency, rate }, to);
    if (result > MAX_CENTS) continue;
    // Worked out the other way round: the exact value lies from half a unit below the result to just under half a unit above.
    const [whole, decimals = ""] = rate.split(".");
    const exact = BigInt(amount) * BigInt(whole + decimals) * BigInt(100);
    const scale = TEN ** BigInt(decimals.length + decimalsOf(currency));
    const unit = BigInt(to === "JPY" ? 100 : 1);
    const cents = BigInt(result);
    const what = `${amount} ${currency} at ${rate} in ${to}: ${result}`;
    expect(cents % unit === BigInt(0), what).toBe(true);
    expect(TWO * exact >= (TWO * cents - unit) * scale, what).toBe(true);
    expect(TWO * exact < (TWO * cents + unit) * scale, what).toBe(true);
  }
});

test("where floating point would be wrong", () => {
  // 1.005 is a little less than that in binary.
  expect(convert({ amount: 100, currency: "USD", rate: "1.005" }, "EUR")).toBe(101);
  expect(convert({ amount: 5, currency: "USD", rate: "0.1" }, "EUR")).toBe(1);
  expect(convert({ amount: 4, currency: "USD", rate: "0.1" }, "EUR")).toBe(0);
  expect(convert({ amount: 999_999_999_999, currency: "THB", rate: "9.99999999999999" }, "INR")).toBe(9_999_999_999_990);
});

test("currencies with no decimals or three, as what was paid and as what a group counts in", () => {
  expect(convert({ amount: 1500, currency: "JPY", rate: "0.57283" }, "INR")).toBe(85925);
  expect(convert({ amount: 1_250_000, currency: "VND", rate: "0.00356" }, "INR")).toBe(445000);
  expect(convert({ amount: 12_345, currency: "KWD", rate: "298.01" }, "INR")).toBe(367893);
  // Whole yen, which are counted in hundredths like everything in a group.
  expect(convert({ amount: 1010, currency: "USD", rate: "157.31" }, "JPY")).toBe(158900);
  expect(formatOriginal({ amount: 1500, currency: "JPY" })).toBe("¥1,500");
  expect(formatOriginal({ amount: 12_345, currency: "KWD" }).replace(/\s/, " ")).toBe("KWD 12.345");
  expect(formatOriginal({ amount: 100_050, currency: "THB" }).replace(/\s/, " ")).toBe("THB 1,000.50");
});

// Bun has the decimals of ISO 4217, so this can compare with those. Browsers have fewer for some, like HUF: that amounts still have all of theirs there is
// tested in e2e/browser/currencies.spec.ts.
test("every currency has the decimals of ISO 4217, and a group's own is always counted in hundredths", () => {
  expect(new Set(PAID_IN).size).toBe(PAID_IN.length);
  expect(CURRENCIES.filter((c) => !PAID_IN.includes(c))).toEqual([]);
  const known = (currency: string) => new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
  expect(PAID_IN.filter((c) => known(c) !== decimalsOf(c))).toEqual([]);
  expect(unitToInput(100_000, unitOf("JPY", "JPY"))).toBe("1000.00");
  expect(unitToInput(1000, unitOf("JPY", "INR"))).toBe("1000");
  expect(unitOf("JPY", "INR")).toBe(unitOf("JPY", "INR"));
});

describe("a rate someone types", () => {
  test.each([
    ["83.25", "83.25"],
    [" 83,2 ", "83.2"],
    ["2,7261", "2.7261"],
    ["0,356", "0.356"],
    [".5", "0.5"],
    ["0.00356", "0.00356"],
    ["1.234", "1.234"],
    ["083.2500", "83.25"],
    ["100", "100"],
    ["1.0", "1"],
    ["1,234.5", "1234.5"],
    ["1000000", "1000000"],
    ["0.00000000000001", "0.00000000000001"],
  ])("%s is %s", (text, rate) => expect(readRate(text)).toEqual({ rate, error: null }));

  test.each([
    ["83,245", "“83,245” could mean two different rates. Type 83.245 or 83245."],
    ["", "Enter the exchange rate as a number, like 83.25."],
    ["abc", "Enter the exchange rate as a number, like 83.25."],
    ["-2", "Enter the exchange rate as a number, like 83.25."],
    ["1e3", "Enter the exchange rate as a number, like 83.25."],
    ["0.00", "The exchange rate has to be more than zero."],
    ["0.000000000000001", "An exchange rate can have at most 14 decimals."],
    ["1000001", "That exchange rate is too high."],
    ["99999999999999999999", "That exchange rate is too high."],
  ])("%j isn't one", (text, error) => expect(readRate(text)).toEqual({ rate: null, error }));

  test("only one spelling of each is stored", () => {
    for (const rate of ["1", "0.5", "83.25", "1000000"]) expect(isRate(rate), rate).toBe(true);
    for (const rate of ["1.0", "01", ".5", "0", "0.0", "-1", "1e3", "1,5", "1000000.1", "NaN", "Infinity", "", " 1", 1, null, undefined])
      expect(isRate(rate), String(rate)).toBe(false);
  });
});

test("a total gives the shortest rate that leads to exactly it, and the same total again", () => {
  expect(rateFor({ amount: 100_000, currency: "THB" }, 251_237, "INR")).toBe("2.51237");
  expect(rateFor({ amount: 100_000, currency: "THB" }, 250_000, "INR")).toBe("2.5");
  expect(rateFor({ amount: 300, currency: "USD" }, 100, "EUR")).toBe("0.333");
  expect(rateFor({ amount: 1000, currency: "JPY" }, 57_283, "INR")).toBe("0.57283");
  // There are no half yen, and no rate that's too high or for nothing.
  expect(rateFor({ amount: 1000, currency: "USD" }, 157_350, "JPY")).toBeNull();
  expect(rateFor({ amount: 1, currency: "USD" }, MAX_CENTS, "EUR")).toBeNull();
  for (const [amount, cents] of [[0, 100], [100, 0], [NaN, 100], [100, NaN]]) expect(rateFor({ amount, currency: "USD" }, cents, "EUR")).toBeNull(); // biome-ignore format: a table
  for (let i = 0; i < 5000; i++) {
    const [currency, to] = [pick(PAID_IN), pick(CURRENCIES)];
    const amount = 1 + upTo(10 ** (1 + upTo(8)));
    const cents = (1 + upTo(10 ** (1 + upTo(8)))) * (to === "JPY" ? 100 : 1);
    const rate = rateFor({ amount, currency }, cents, to);
    if (rate === null) continue;
    expect(isRate(rate), rate).toBe(true);
    expect(convert({ amount, currency, rate }, to), `${amount} ${currency} for ${cents} ${to}`).toBe(cents);
  }
});

test("converted parts add up to the converted total, are less than a cent off, and don't depend on the order", () => {
  for (let i = 0; i < 5000; i++) {
    const parts = Array.from({ length: 1 + upTo(8) }, (_, n) => ({ member_id: `m${n}`, amount: 1 + upTo(10 ** (1 + upTo(7))) }));
    const amount = parts.reduce((a, p) => a + p.amount, 0);
    const cents = convert({ amount, currency: pick(PAID_IN), rate: anyRate() }, "INR");
    if (cents > MAX_CENTS) continue;
    const shared = convertParts(cents, parts, (p) => p.amount);
    expect(shared.reduce((a, b) => a + b, 0)).toBe(cents);
    for (const [n, p] of parts.entries()) {
      const off = BigInt(shared[n]) * BigInt(amount) - BigInt(p.amount) * BigInt(cents);
      expect(off < BigInt(amount) && -off < BigInt(amount), `${p.amount} of ${amount} in ${cents}: ${shared[n]}`).toBe(true);
    }
    // As the database gives them back, the biggest first.
    const again = parts.map((p, n) => ({ ...p, was: shared[n] })).sort((a, b) => b.was - a.was || (a.member_id < b.member_id ? -1 : 1));
    expect(convertParts(cents, again, (p) => p.amount)).toEqual(again.map((p) => p.was));
  }
});

test("on a tie the leftover cent goes by the ids", () => {
  const parts = ["b", "c", "a"].map((member_id) => ({ member_id, amount: 100 }));
  expect(convertParts(100, parts, (p) => p.amount)).toEqual([33, 33, 34]);
});

test("a converted bill adds up to the converted total, with every line close to its own", () => {
  for (let i = 0; i < 3000; i++) {
    const items = Array.from({ length: 1 + upTo(10) }, (_, n) => ({ id: `i${n}`, name: `Item ${n}`, amount_cents: 1 + upTo(100_000), member_ids: [`m${upTo(3)}`, "z"] }));
    const sum = items.reduce((a, x) => a + x.amount_cents, 0);
    const bill: Bill = { items, tax_cents: pick([0, upTo(5000)]), tip_cents: pick([0, upTo(5000)]), discount_cents: pick([0, upTo(sum)]) };
    const amount = billTotal(bill);
    const cents = convert({ amount, currency: "THB", rate: anyRate() }, "INR");
    if (cents < 1 || cents > MAX_CENTS) continue;
    const converted = convertBill(bill, amount, cents)!;
    expect(billTotal(converted)).toBe(cents);
    const lines = (b: Bill) => [...b.items.map((x) => x.amount_cents), b.tax_cents, b.tip_cents, b.discount_cents];
    for (const [n, line] of lines(bill).entries()) {
      const off = BigInt(lines(converted)[n]) * BigInt(amount) - BigInt(line) * BigInt(cents);
      expect(off < TWO * BigInt(amount) && -off < TWO * BigInt(amount)).toBe(true);
    }
    expect(convertBill(bill, amount, cents)).toEqual(converted);
    // The shares go by what's printed, and are rounded once.
    const split = splitBill(bill, cents);
    if (!split.ok) throw new Error(split.error);
    expect(split.shares.reduce((a, s) => a + s.share_cents, 0)).toBe(cents);
  }
});

test("something cheap can come to nothing, but what's printed still counts", () => {
  const item = (id: string, amount_cents: number, member: string) => ({ id, name: id, amount_cents, member_ids: [member] });
  const bill: Bill = { items: [item("sweet", 100, "a"), item("rest", 999_900, "b")], tax_cents: 0, tip_cents: 0, discount_cents: 0 };
  const converted = convertBill(bill, 1_000_000, 300)!;
  expect(converted.items.map((i) => i.amount_cents)).toEqual([0, 300]);
  expect(billError(bill)).toBeNull();
});

test("a bill with something on it that's too much to be saved can't be converted", () => {
  const bill = (amount_cents: number, discount_cents: number): Bill => ({
    items: [{ id: null, name: "All", amount_cents, member_ids: ["a"] }],
    tax_cents: 0,
    tip_cents: 0,
    discount_cents,
  });
  expect(convertBill(bill(MAX_CENTS, MAX_CENTS - 1), 1, 100_000_000)).toBeNull();
  expect(convertBill(bill(200, 100), 100, MAX_CENTS)).toBeNull();
  expect(convertBill(bill(200, 100), 100, MAX_CENTS / 2)).toMatchObject({ items: [{ amount_cents: MAX_CENTS }], discount_cents: MAX_CENTS / 2 });
});

test("what's wrong with an original amount", () => {
  const good = { currency: "THB", amount: 100_000, rate: "2.7261", rate_date: null };
  expect(originalError(good, "INR")).toBeNull();
  for (const [changes, error] of [
    [{ currency: "XXX" }, "Choose the currency"],
    [{ currency: "INR" }, "nothing to convert"],
    [{ amount: 0 }, "greater than zero"],
    [{ amount: 1.5 }, "greater than zero"],
    [{ amount: NaN }, "greater than zero"],
    [{ amount: MAX_CENTS + 1 }, "too large"],
    [{ rate: "" }, "Enter the exchange rate"],
    [{ rate: "1e2" }, "Enter the exchange rate"],
    [{ amount: 1, rate: "0.001" }, "comes to nothing"],
    [{ amount: MAX_CENTS, rate: "2" }, "too large"],
  ] as const)
    expect(originalError({ ...good, ...changes }, "INR"), JSON.stringify(changes)).toContain(error);
});

test("amounts are read with the decimals the currency has", () => {
  const read = (text: string, currency: string) => readAmount(text, decimalsOf(currency));
  // There's nothing else 125.000 dong could mean.
  for (const [text, amount] of [["125.000", 125_000], ["125,000", 125_000], ["1.250.000", 1_250_000], ["1500", 1500], ["1500.00", 1500], ["1000 / 3", 333]] as const) expect(read(text, "VND").cents, text).toBe(amount); // biome-ignore format: a table
  expect(read("12.50", "JPY")).toEqual({ cents: NaN, error: "This currency has no decimals.", isSum: false });
  for (const [text, amount] of [["1.234", 1234], ["12.5", 12_500], ["1,234.500", 1_234_500], ["1.250 + 2", 3250], ["10 / 3", 3333]] as const) expect(read(text, "KWD").cents, text).toBe(amount); // biome-ignore format: a table
  expect(read("12,500", "KWD")).toEqual({ cents: NaN, error: "“12,500” could mean two different amounts. Type 12500 or 12.500.", isSum: false });
  expect(read("12.500", "THB").error).toBe("“12.500” could mean two different amounts. Type 12500 or 12.50.");
});

test("the choices start with what a group used before", () => {
  const { recent, others } = currencyChoices("INR", ["THB", "INR", "USD", "THB"]);
  expect(recent).toEqual(["THB", "USD"]);
  expect([...others, ...recent, "INR"].sort()).toEqual([...PAID_IN].sort());
});
