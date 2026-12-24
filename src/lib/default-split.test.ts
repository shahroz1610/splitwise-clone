import { expect, test } from "bun:test";
import { describeSplit, usableDefault } from "./default-split";
import type { DefaultSplit } from "./types";

const split = (split_type: DefaultSplit["split_type"], values: Record<string, number>): DefaultSplit => ({
  split_type,
  entries: Object.entries(values).map(([member_id, value]) => ({ member_id, value })),
});
const active = (...ids: string[]) => ids.map((id) => ({ id }));

test("counts only while everyone in it is active", () => {
  const usual = split("percent", { Anna: 60, Ben: 40 });
  expect(usableDefault(usual, active("Anna", "Ben", "Cleo"))).toBe(usual);
  expect(usableDefault(usual, active("Anna", "Cleo"))).toBeNull();
  expect(usableDefault(usual, [])).toBeNull();
  expect(usableDefault(null, active("Anna"))).toBeNull();
});

test("is described in words", () => {
  const words = (s: DefaultSplit) => describeSplit(s, (id) => id);
  expect(words(split("equal", { Anna: 0, Ben: 0 }))).toBe("equally between Anna and Ben");
  expect(words(split("equal", { Anna: 0, Ben: 0, Cleo: 0 }))).toBe("equally between Anna, Ben and Cleo");
  expect(words(split("equal", { Anna: 0 }))).toBe("everything for Anna");
  expect(words(split("percent", { Anna: 66.667, Ben: 33.333 }))).toBe("Anna 66.667%, Ben 33.333%");
  expect(words(split("shares", { Anna: 2, Ben: 1 }))).toBe("Anna 2 shares, Ben 1 share");
});
