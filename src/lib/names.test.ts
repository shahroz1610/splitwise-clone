import { expect, test } from "bun:test";
import { joinNames, shortNames } from "./names";

test("names are joined into a sentence, shorter where there's little room", () => {
  const names = ["Anna", "Ben", "Cleo", "Dan"];
  expect([1, 2, 3, 4].map((n) => joinNames(names.slice(0, n)))).toEqual(["Anna", "Anna and Ben", "Anna, Ben and Cleo", "Anna, Ben, Cleo and Dan"]);
  expect([1, 2, 3, 4].map((n) => shortNames(names.slice(0, n)))).toEqual(["Anna", "Anna and Ben", "Anna and 2 others", "Anna and 3 others"]);
});
