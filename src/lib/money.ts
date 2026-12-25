/** The largest amount that can be saved. A bill of those still adds up exactly. */
export const MAX_CENTS = 1e13;

const formatters = new Map<string, Intl.NumberFormat>();

export function formatMoney(cents: number, currency: string): string {
  let f = formatters.get(currency);
  if (!f) {
    try {
      f = new Intl.NumberFormat(undefined, { style: "currency", currency });
    } catch {
      f = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    formatters.set(currency, f);
  }
  return f.format(cents / 100);
}

// The number formats people type. Anything else is rejected rather than guessed at.
const PLAIN = /^(\d+\.?\d*|\.\d+)$/; // 12  12.5  1.250  .5
const DECIMAL_COMMA = /^(\d+,\d{0,2}|,\d{1,2})$/; // 12,5  12,50
const COMMA_GROUPS = /^([1-9]\d{0,2}(,\d{3})+|[1-9]\d?(,\d{2})*,\d{3})(\.\d*)?$/; // 1,250.00  1,00,000 (Indian)
const DOT_GROUPS = /^[1-9]\d{0,2}((\.\d{3})+,\d{1,2}|(\.\d{3}){2,})$/; // 1.250,00  1.250.000

/**
 * The digits of an unsigned number typed with either decimal convention, as "1250.5", or null if it's malformed.
 * A lone comma before exactly three digits groups thousands ("1,250" is 1250); a lone dot is always a decimal point.
 */
export function parseDigits(s: string): string | null {
  if (PLAIN.test(s)) return s;
  if (DECIMAL_COMMA.test(s)) return s.replace(",", ".");
  if (COMMA_GROUPS.test(s)) return s.replace(/,/g, "");
  if (DOT_GROUPS.test(s)) return s.replace(/\./g, "").replace(",", ".");
  return null;
}

/** Parse a number typed with either decimal convention, see above. Returns NaN for malformed input. */
export function parseDecimal(text: string): number {
  const [, sign, s] = /^([+-]?)(.*)$/.exec(text.trim()) ?? ["", "", ""];
  const digits = parseDigits(s);
  return digits === null ? NaN : Number(sign + digits);
}

// "12.500" is 12.50 to some people and 12500 to others.
const AMBIGUOUS = /^[1-9]\d{0,2}\.\d{3}$/;

// In a currency with three decimals it's the comma: 12,500 dinars, or 12.500?
const AMBIGUOUS_COMMA = /^[1-9]\d{0,2},\d{3}$/;

/**
 * For an amount that could be read two ways, a message asking for a clearer spelling. Null for anything else.
 * In a sum, unlike in an amount by itself, the third decimal counts, so there the suggestion keeps it.
 */
export function ambiguousAmount(text: string, inSum = false, decimals = 2): string | null {
  const s = text.trim();
  if (decimals === 3 && AMBIGUOUS_COMMA.test(s)) return `“${s}” could mean two different amounts. Type ${s.replace(",", "")} or ${s.replace(",", ".")}.`;
  // By itself, an amount without decimals has only one meaning.
  if (decimals === 3 || (decimals === 0 && !inSum)) return null;
  if (!AMBIGUOUS.test(s)) return null;
  return `“${s}” could mean two different amounts. Type ${s.replace(".", "")} or ${Number(s).toFixed(inSum ? 4 : 2)}.`;
}

/**
 * Parse a user-entered amount like "12.5" or "12,50" into cents, or into the smallest unit of a currency with another number of decimals. Returns NaN for
 * invalid or ambiguous input.
 */
export function toCents(value: string | number, decimals = 2): number {
  // 125.000 dong: there it can only group thousands.
  const text = decimals === 0 && typeof value === "string" ? value.trim().replace(AMBIGUOUS, (s) => s.replace(".", "")) : value;
  const n = typeof text === "number" ? text : ambiguousAmount(text, false, decimals) ? NaN : parseDecimal(text);
  if (!Number.isFinite(n) || (decimals === 0 && !Number.isInteger(n))) return NaN;
  return Math.round(n * 10 ** decimals);
}

export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

export const CURRENCIES = ["USD", "EUR", "GBP", "INR", "PKR", "AED", "SAR", "CAD", "AUD", "JPY", "SGD", "CHF"];
