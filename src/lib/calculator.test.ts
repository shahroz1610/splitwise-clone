import { expect, test } from "bun:test";
import { readAmount } from "./calculator";
import { ambiguousAmount, toCents } from "./money";

const SUMS: [string, number][] = [
  ["12,50 + 8 * 2", 2850],
  ["12.50+8", 2050],
  ["8 * 2 + 12,50", 2850],
  ["(12,50 + 8) * 2", 4100],
  ["20 - 5 - 3", 1200],
  ["100 / 5 / 2", 1000],
  ["100 / 5 * 2", 4000],
  ["2 × 3 ÷ 4", 150],
  ["10 − 4", 600],
  ["-5 + 10", 500],
  ["10 - -5", 1500],
  ["-(2 - 5) * 2", 600],
  ["-6 / -4", 150],
  ["10 / (2 - 7) * -1", 200],
  ["((7))", 700],
  [" 1 + 1 ", 200],
  // Each number follows the rules for plain amounts.
  ["1,250 + 1", 125100],
  ["1.250,00 + 1,50", 125150],
  ["1,00,000 + ,5", 10000050],
  // Rounded once, at the end.
  ["10 / 3", 333],
  ["10 / 3 * 3", 1000],
  ["0.125 + 0.125", 25],
  ["0.004 * 100", 40],
  ["2.01 / 2", 101],
  ["0.335 * 3", 101],
  ["0.1 + 0.2", 30],
  ["100 * 1.19", 11900],
];

test("sums follow the usual precedence and are rounded once", () => {
  for (const [text, cents] of SUMS) expect(readAmount(text), text).toEqual({ cents, error: null, isSum: true });
});

test("plain amounts read exactly as before", () => {
  for (const text of ["", " ", "12", "12.5", " 12,50 ", "1,250", "1.250,00", "1,00,000", "12.500", "-5", "+5", "-", "+", "abc", "1 250", "1e3", ".", "0", "1.005"]) {
    expect(readAmount(text), JSON.stringify(text)).toEqual({ cents: toCents(text), error: ambiguousAmount(text), isSum: false });
  }
});

const refused = (text: string) => {
  const { cents, error, isSum } = readAmount(text);
  expect(cents, text).toBeNaN();
  expect(isSum, text).toBe(true);
  return error;
};

test("an amount that could be read two ways is refused inside a sum too, suggesting spellings that keep its value", () => {
  for (const text of ["12.500 + 1", "1 + 12.500", "2 * (12.500 - 3)", "12.500 +"])
    expect(refused(text), text).toBe("“12.500” could mean two different amounts. Type 12500 or 12.5000.");
  // Two decimals would do for an amount, but not for a factor.
  expect(refused("100 * 1.085")).toEndWith("Type 1085 or 1.0850.");
  expect(readAmount("100 * 1085").cents).toBe(10850000);
  expect(readAmount("100 * 1.0850").cents).toBe(10850);
});

test("dividing by zero is refused", () => {
  // The last two are only zero when worked out exactly.
  for (const text of ["5 / 0", "5 ÷ (2 - 2)", "0 / 0", "5 / (0.1 + 0.2 - 0.3)", "5 / (1 / 3 * 3 - 1)"]) expect(refused(text), text).toMatch(/divide by zero/);
});

test("unfinished sums say so", () => {
  for (const text of ["12 +", "12 *", "(12 + 3", "(", "5 - -", "12 + ("]) expect(refused(text), text).toMatch(/isn't finished/);
});

test("anything malformed is refused rather than guessed at", () => {
  for (const text of [
    "* 5",
    "5 + * 3",
    "5 + + 3",
    "+5 + + 3",
    "--5",
    "5 --- 2",
    "()",
    "5 ()",
    "2 (3)",
    "(2) 3",
    "5 + 3)",
    ")",
    "1 2 + 3",
    "5 + abc",
    "5 + 1,2,3",
    "5 + $3",
    "2 ** 3",
    "5 // 2",
    "1e3 + 1",
    "5 + 3 = 8",
    "0x10 + 1",
    "10% + 1",
  ]) {
    expect(refused(text), text).toMatch(/Can't read that sum/);
  }
});

test("a sum has to come to a usable amount", () => {
  for (const text of ["5 - 5", "5 - 8", "2 * -3", "0 * 5", "0.004 + 0", "-(5 + 3)"]) expect(refused(text), text).toMatch(/more than zero/);
  expect(refused("99999999999 * 99999999999")).toMatch(/too large/);
  expect(refused("(".repeat(100_000))).toMatch(/too long/);
});
