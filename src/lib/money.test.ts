import { expect, test } from "bun:test";
import { ambiguousAmount, centsToInput, parseDecimal, toCents } from "./money";

const VALID: [string, number][] = [
  ["12", 1200],
  ["12.5", 1250],
  ["12.50", 1250],
  ["12,5", 1250],
  ["12,50", 1250],
  [" 12,50 ", 1250],
  ["0,99", 99],
  [",5", 50],
  [".5", 50],
  ["12.", 1200],
  ["12,", 1200],
  ["0.125", 13],
  ["1250.500", 125050],
  ["1,250", 125000],
  ["1,250.00", 125000],
  ["1.250,00", 125000],
  ["1,250,000", 125000000],
  ["1.250.000", 125000000],
  ["1.250.000,75", 125000075],
  ["1,00,000", 10000000],
  ["1,00,000.50", 10000050],
  ["12,34,567.89", 123456789],
  ["-5", -500],
];

const MALFORMED = [
  "",
  " ",
  ".",
  ",",
  "-",
  "abc",
  "12abc",
  "$12",
  "1 250",
  "1e3",
  "0x10",
  "Infinity",
  "1,2,3",
  "12,50,00",
  "1,25,00",
  "1,2500",
  "0,125",
  "1250,000",
  "1,,250",
  "1,250,",
  "12.500",
  "1.250",
  "999.999",
  " 12.500 ",
  "1.2.3",
  "1.25.00",
  "1.250.00",
  "1.250,000",
  "1,250,00",
  "1,250.00.00",
  "1.250,00,00",
  "--5",
];

test("toCents reads both decimal conventions", () => {
  for (const [text, cents] of VALID) expect(toCents(text), text).toBe(cents);
});

test("toCents rejects malformed input instead of guessing", () => {
  for (const text of MALFORMED) expect(Number.isNaN(toCents(text)), JSON.stringify(text)).toBe(true);
});

test("toCents accepts numbers", () => {
  expect(toCents(12.34)).toBe(1234);
  expect(Number.isNaN(toCents(Infinity))).toBe(true);
});

test("centsToInput round-trips through toCents", () => {
  for (const cents of [1, 99, 100, 125000, 123456789]) expect(toCents(centsToInput(cents))).toBe(cents);
});

test("an amount that could be read two ways asks for a clearer spelling", () => {
  expect(ambiguousAmount("12.500")!).toMatch(/Type 12500 or 12\.50\./);
  expect(ambiguousAmount(" 1.250 ")!).toMatch(/Type 1250 or 1\.25\./);
  for (const clear of ["", "abc", "12500", "12.50", "12,500", "0.125", "12.5000", "1250.500", "1.250,00", "1.250.000"]) {
    expect(ambiguousAmount(clear), clear).toBe(null);
  }
});

test("parseDecimal keeps the precision percentages and shares need", () => {
  expect(parseDecimal("12.500")).toBe(12.5);
  expect(parseDecimal("33.333")).toBe(33.333);
  expect(parseDecimal("33,33")).toBe(33.33);
});
