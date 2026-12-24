import { expect, test } from "bun:test";
import { isVisible, oneLine, severalLines } from "./text";

test("control characters, halves of characters and different line breaks are cleaned up", () => {
  expect(oneLine(" a\u0000b\r\n\tc  d\ud800 ")).toBe("a b c d\ufffd");
  expect(severalLines(" a\u0000b\r\n\tc  d\ud800\re\u0085\n")).toBe("ab\n\tc  d\ufffd\ne");
  expect(severalLines("a\u0085b\u2028c\u2029d\r\r\ne")).toBe("a\nb\nc\nd\n\ne");
  // Only names are compared, so only those have to be written in one way.
  expect(severalLines("e\u0301")).toBe("e\u0301");
  expect(oneLine("e\u0301")).toBe("\u00e9");
});

test("what can be seen", () => {
  for (const s of ["a", "5", "-", "👩‍👩‍👧", "❤️", "نبيذ", "\u200b.", "\ufffd"]) expect(isVisible(s), s).toBe(true);
  for (const s of ["", " \n", "\u00a0", "\u200b\u200d\ufeff", "\u00ad", "\u3164", "\ufe0f", "\u2800", "\u202e", "\u0000"]) expect(isVisible(s), JSON.stringify(s)).toBe(false);
});
