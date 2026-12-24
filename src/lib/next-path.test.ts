import { expect, test } from "bun:test";
import { safeNextPath } from "./next-path";

test("keeps invite and group pages", () => {
  const invite = `/join/${"0123456789abcdef".repeat(2)}`;
  const group = "/groups/3f2504e0-4f89-41d3-9a0c-0305e82c3301";
  expect(safeNextPath(invite)).toBe(invite);
  expect(safeNextPath(group)).toBe(group);
});

test("sends everything else to the group list", () => {
  const code = "0123456789abcdef".repeat(2);
  for (const bad of [
    undefined,
    null,
    42,
    "",
    "/",
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    `//evil.example/join/${code}`,
    `https://evil.example/join/${code}`,
    `/join/${code}/../../evil`,
    `/join/${code}\n`,
    `/join/${code}?next=//evil.example`,
    `/join/${code}@evil.example`,
    "/join/short",
    // The right characters, but too few or too many.
    "/join/abc",
    `/join/${code.slice(1)}`,
    `/join/${code}0`,
    "/auth/signout",
  ]) {
    expect(safeNextPath(bad), String(bad)).toBe("/");
  }
});
