import { formatMoney, MAX_CENTS, parseDigits } from "./money";
import { allocateExactly } from "./splits";
import type { Bill, Original } from "./types";

/**
 * What an expense can have been paid in: the currencies in use, by their codes in ISO 4217. A group can have fewer, see CURRENCIES.
 * Frankfurter has a rate for each of these.
 */
export const PAID_IN = (
  "AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB " +
  "EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA " +
  "MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP " +
  "STN SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW"
).split(" ");

// By ISO 4217, and the same as currency_decimals in the database.
const NO_DECIMALS = "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split(" ");
const THREE_DECIMALS = "BHD IQD JOD KWD LYD OMR TND".split(" ");

/**
 * How many decimals amounts in a currency have. Only for what an expense was paid in: that's kept in the currency's own smallest unit. What a group
 * counts in is always in hundredths, whatever its currency.
 */
export const decimalsOf = (currency: string) => (NO_DECIMALS.includes(currency) ? 0 : THREE_DECIMALS.includes(currency) ? 3 : 2);

const formatters = new Map<string, Intl.NumberFormat>();
/**
 * An amount in the smallest unit of the currency it was paid in, like "THB 1,000.00". Always with all its decimals: left to themselves, browsers show none
 * for some currencies, like the forint, and 12.50 as 13.
 */
export function formatOriginal({ amount, currency }: Pick<Original, "amount" | "currency">): string {
  const decimals = decimalsOf(currency);
  let f = formatters.get(currency);
  if (!f) {
    f = new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    formatters.set(currency, f);
  }
  return f.format(amount / 10 ** decimals);
}

/** Without the sign, as it's typed: "1000.00", or "1000" for yen. */
export const amountToInput = (amount: number, currency: string) => (amount / 10 ** decimalsOf(currency)).toFixed(decimalsOf(currency));

/** What amounts are typed in, and how they're counted: a group's own currency in hundredths, any other one in its smallest unit. */
export interface Unit {
  currency: string;
  decimals: number;
  fmt: (amount: number) => string;
}

const units = new Map<string, Unit>();
/** The unit for amounts in `currency`, in a group that counts in `own`. The same one each time, so that nothing is drawn again because of it. */
export function unitOf(currency: string, own: string): Unit {
  const key = currency === own ? `own ${own}` : currency;
  let unit = units.get(key);
  if (!unit) {
    unit =
      currency === own
        ? { currency, decimals: 2, fmt: (amount) => formatMoney(amount, currency) }
        : { currency, decimals: decimalsOf(currency), fmt: (amount) => formatOriginal({ amount, currency }) };
    units.set(key, unit);
  }
  return unit;
}

/** An amount in a unit as it's typed. */
export const unitToInput = (amount: number, { decimals }: Unit) => (amount / 10 ** decimals).toFixed(decimals);

// The limits of the column in the database. The highest real rate into a currency a group can have is around 1000, and the lowest around 0.0000005.
const MAX_RATE = 1e6;
const MAX_RATE_DECIMALS = 14;

const ZERO = BigInt(0);
const TWO = BigInt(2);
const pow10 = (n: number) => BigInt(10) ** BigInt(n);

/** Whether it's a rate as they're stored and sent: a plain decimal number without zeros nobody needs, like "2.7261". Always text, so that it stays exact. */
export function isRate(rate: unknown): rate is string {
  return typeof rate === "string" && /^(0|[1-9]\d{0,6})(\.\d{0,13}[1-9])?$/.test(rate) && Number(rate) > 0 && Number(rate) <= MAX_RATE;
}

/** Read a rate someone typed, with either decimal convention. */
export function readRate(text: string): { rate: string; error: null } | { rate: null; error: string } {
  const s = text.trim();
  // Unlike in an amount, three decimals are nothing special here. But is it a decimal comma?
  if (/^[1-9]\d{0,2},\d{3}$/.test(s)) return { rate: null, error: `“${s}” could mean two different rates. Type ${s.replace(",", ".")} or ${s.replace(",", "")}.` };
  const digits = /^\d*,\d+$/.test(s) ? s.replace(",", ".") : parseDigits(s);
  if (digits === null) return { rate: null, error: "Enter the exchange rate as a number, like 83.25." };
  const [whole, decimals = ""] = digits.split(".");
  const kept = decimals.replace(/0+$/, "");
  const rate = `${whole.replace(/^0+/, "") || "0"}${kept && `.${kept}`}`;
  if (rate === "0") return { rate: null, error: "The exchange rate has to be more than zero." };
  if (kept.length > MAX_RATE_DECIMALS) return { rate: null, error: `An exchange rate can have at most ${MAX_RATE_DECIMALS} decimals.` };
  return isRate(rate) ? { rate, error: null } : { rate: null, error: "That exchange rate is too high." };
}

/**
 * What an amount comes to in a group's currency, in hundredths. The one rule for it, here and in converted_cents in the database: worked out exactly and
 * rounded once, half up, to the smallest unit of the group's currency. For yen that's a whole one.
 */
export function convert({ amount, currency, rate }: Pick<Original, "amount" | "currency" | "rate">, to: string): number {
  const [whole, decimals = ""] = rate.split(".");
  const places = Math.min(decimalsOf(to), 2);
  const top = BigInt(amount) * BigInt(whole + decimals) * pow10(places);
  const bottom = pow10(decimals.length + decimalsOf(currency));
  return Number((top * TWO + bottom) / (bottom * TWO)) * 10 ** (2 - places);
}

/** The shortest rate at which an amount comes to exactly this total, for someone who knows the total rather than the rate. Null if there's none. */
export function rateFor({ amount, currency }: Pick<Original, "amount" | "currency">, cents: number, to: string): string | null {
  if (!(amount > 0 && cents > 0)) return null;
  const bottom = BigInt(amount) * BigInt(100);
  for (let places = 0; places <= MAX_RATE_DECIMALS; places++) {
    const top = BigInt(cents) * pow10(decimalsOf(currency) + places);
    const digits = (top * TWO + bottom) / (bottom * TWO);
    if (digits === ZERO) continue;
    const text = digits.toString().padStart(places + 1, "0");
    const rate = places ? `${text.slice(0, -places)}.${text.slice(-places)}` : text;
    if (isRate(rate) && convert({ amount, currency, rate }, to) === cents) return rate;
  }
  return null;
}

/** What's wrong with an amount in another currency, or null if nothing is. */
export function originalError(original: Original, to: string): string | null {
  const { currency, amount, rate } = original;
  if (!PAID_IN.includes(currency)) return "Choose the currency it was paid in.";
  if (currency === to) return `The group's currency is ${to} already, so there's nothing to convert.`;
  if (!Number.isInteger(amount) || amount <= 0) return "Enter an amount greater than zero.";
  if (amount > MAX_CENTS) return "The amount is too large.";
  if (!isRate(rate)) return "Enter the exchange rate.";
  const cents = convert(original, to);
  if (cents <= 0) return `At that rate it comes to nothing in ${to}.`;
  if (cents > MAX_CENTS) return "At that rate the amount is too large.";
  return null;
}

/**
 * Share a converted total between parts that were entered in the other currency. They add up to it exactly, by the rule for leftover cents that everything
 * uses; on a tie they go by the ids, so saving again changes nothing. The parts have to add up to the original amount.
 */
export function convertParts<T extends { member_id: string }>(cents: number, parts: T[], amountOf: (part: T) => number): number[] {
  const order = parts.map((p, i) => ({ id: p.member_id, i })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const shared = allocateExactly(
    cents,
    order.map(({ i }) => BigInt(amountOf(parts[i]))),
  );
  const result: number[] = [];
  for (const [k, { i }] of order.entries()) result[i] = shared[k];
  return result;
}

/**
 * A bill in the group's currency, from one in the other currency that comes to `amount`. What's on it adds up to `cents`. Null if something on it is too much
 * to be saved, which it can be next to a large discount.
 */
export function convertBill(bill: Bill, amount: number, cents: number): Bill | null {
  // Everything that counts up has to come to the total and the discount together.
  const discount_cents = Number((BigInt(bill.discount_cents) * BigInt(cents) * TWO + BigInt(amount)) / (BigInt(amount) * TWO));
  if (discount_cents > MAX_CENTS) return null;
  const parts = allocateExactly(cents + discount_cents, [...bill.items.map((i) => i.amount_cents), bill.tax_cents, bill.tip_cents].map(BigInt));
  if (parts.some((part) => part > MAX_CENTS)) return null;
  const [tax_cents, tip_cents] = parts.slice(-2);
  return { items: bill.items.map((item, i) => ({ ...item, amount_cents: parts[i] })), tax_cents, tip_cents, discount_cents };
}

/** The choices for what an expense was paid in: the group's own currency, what it used before, and then the others. */
export function currencyChoices(own: string, used: string[]) {
  const recent = [...new Set(used)].filter((c) => c !== own);
  return { recent, others: PAID_IN.filter((c) => c !== own && !recent.includes(c)) };
}

let names: Intl.DisplayNames | null | undefined;
/** Like "Thai Baht", or just the code where that isn't known. */
export function currencyName(currency: string): string {
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames(undefined, { type: "currency" });
    } catch {
      names = null;
    }
  }
  return names?.of(currency) ?? currency;
}
