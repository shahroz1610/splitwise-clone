import { expect, test } from "bun:test";
import { cronSecretMatches, secretMatches } from "./secrets";

test("only the secret itself matches", () => {
  expect(secretMatches("letmein", "letmein")).toBe(true);
  for (const wrong of ["", "letmei", "letmein ", "Letmein", null]) expect(secretMatches(wrong, "letmein")).toBe(false);
  expect(cronSecretMatches("Bearer s3cret", "s3cret")).toBe(true);
  for (const wrong of [null, "", "s3cret", "Bearer ", "bearer s3cret", "Bearer s3cret2"]) expect(cronSecretMatches(wrong, "s3cret")).toBe(false);
});

test("without a secret nothing does, not even nothing", () => {
  for (const unset of [undefined, ""]) {
    for (const input of [null, "", "undefined"]) expect(secretMatches(input, unset)).toBe(false);
    for (const input of [null, "", "Bearer ", "Bearer undefined", "Bearer"]) expect(cronSecretMatches(input, unset)).toBe(false);
  }
});
