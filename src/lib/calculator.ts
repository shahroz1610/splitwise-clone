import { ambiguousAmount, parseDigits, toCents } from "./money";

export interface TypedAmount {
  /** NaN when what was typed can't be used. */
  cents: number;
  /** Why it can't be used, when there's more to say than "enter an amount". */
  error: string | null;
  /** Whether it's a sum rather than a plain amount. */
  isSum: boolean;
}

/** An exact fraction, so nothing is rounded before the end: 2.01 / 2 is 1.005, which floating point puts just below. */
interface Fraction {
  n: bigint;
  d: bigint;
}

class SumError extends Error {}

const [ZERO, TWO, HUNDRED] = [0, 2, 100].map(BigInt);
const SAME_AS: Record<string, string> = { "×": "*", "÷": "/", "−": "-" };
// Far longer than any real sum. Keeps a pasted wall of brackets from exhausting the stack.
const MAX_LENGTH = 200;

/** Read an amount field: a plain amount, by the usual rules, or a sum such as "12,50 + 8 * 2" of amounts that each follow them. */
export function readAmount(text: string): TypedAmount {
  // A sign in front is part of the number.
  const isSum = /[-+*/()×÷−]/.test(text.trim().replace(/^[-+]/, ""));
  if (!isSum) return { cents: toCents(text), error: ambiguousAmount(text), isSum };
  try {
    return { cents: evaluate(text), error: null, isSum };
  } catch (err) {
    if (err instanceof SumError) return { cents: NaN, error: err.message, isSum };
    throw err;
  }
}

function evaluate(text: string): number {
  if (text.length > MAX_LENGTH) throw new SumError("That sum is too long.");
  const tokens = (text.match(/[\d.,]+|\S/g) ?? []).map((t) => SAME_AS[t] ?? t);
  let at = 0;
  const take = (...options: string[]) => (options.includes(tokens[at]) ? tokens[at++] : null);

  function sum(): Fraction {
    let left = product();
    for (let op = take("+", "-"); op; op = take("+", "-")) {
      const right = product();
      left = { n: left.n * right.d + (op === "+" ? right.n : -right.n) * left.d, d: left.d * right.d };
    }
    return left;
  }

  function product(): Fraction {
    let left = factor();
    for (let op = take("*", "/"); op; op = take("*", "/")) {
      const right = factor();
      if (op === "/" && right.n === ZERO) throw new SumError("You can't divide by zero.");
      left = op === "*" ? { n: left.n * right.n, d: left.d * right.d } : { n: left.n * right.d, d: left.d * right.n };
    }
    return left;
  }

  function factor(): Fraction {
    const negative = take("-") !== null;
    const value = take("(") ? bracket() : number();
    return negative ? { n: -value.n, d: value.d } : value;
  }

  function bracket(): Fraction {
    const value = sum();
    if (!take(")")) throw unreadable();
    return value;
  }

  function number(): Fraction {
    const token = tokens[at] ?? "";
    const unclear = ambiguousAmount(token, true);
    if (unclear) throw new SumError(unclear);
    const digits = parseDigits(token);
    if (digits === null) throw unreadable();
    at++;
    const [whole, decimals = ""] = digits.split(".");
    return { n: BigInt(whole + decimals), d: BigInt(10) ** BigInt(decimals.length) };
  }

  const unreadable = () => new SumError(at >= tokens.length ? "That sum isn't finished yet." : "Can't read that sum. Check the numbers and signs in it.");

  const { n, d } = sum();
  if (at < tokens.length) throw unreadable();
  // Dividing by something negative leaves the minus sign underneath.
  const [top, bottom] = d < ZERO ? [-n, -d] : [n, d];
  const cents = top <= ZERO ? 0 : Number((top * HUNDRED * TWO + bottom) / (bottom * TWO));
  if (cents < 1) throw new SumError("That sum has to come to more than zero.");
  if (!Number.isSafeInteger(cents)) throw new SumError("That sum is too large.");
  return cents;
}
