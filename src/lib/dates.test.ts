import { expect, test } from "bun:test";
import { formatDay, isDate } from "./dates";

test("only days that exist", () => {
  for (const day of ["2026-01-31", "2028-02-29", "0001-01-01", "9999-12-31"]) expect(isDate(day), day).toBe(true);
  for (const day of [
    "2026-02-29",
    "2026-02-30",
    "2026-04-31",
    "2026-13-01",
    "2026-00-10",
    "2026-01-00",
    "0000-01-01",
    "2026-1-1",
    "26-01-01",
    "2026-01-01T00:00",
    " 2026-01-01",
    "",
    null,
    20260101,
  ])
    expect(isDate(day), String(day)).toBe(false);
});

test("a day in a text is the same one everywhere", () => {
  expect(["2026-01-31", "2026-12-01"].map(formatDay)).toEqual(["Jan 31, 2026", "Dec 1, 2026"]);
});
