import { beforeEach, expect, test } from "bun:test";
import { isInstalled } from "./device";

let shownAs = "browser";
const remembered = new Map<string, string>();
Object.assign(globalThis, {
  window: { matchMedia: (query: string) => ({ matches: query === `(display-mode: ${shownAs})` }) },
  sessionStorage: { getItem: (key: string) => remembered.get(key) ?? null, setItem: (key: string, value: string) => remembered.set(key, value) },
});
beforeEach(() => remembered.clear());

test.each([
  ["standalone", true],
  ["minimal-ui", true],
  ["browser", false],
])("a window that's %s", (mode, installed) => {
  shownAs = mode;
  expect(isInstalled()).toBe(installed);
});

test("in full screen it's what the window was before, because a browser tab looks the same then", () => {
  shownAs = "browser";
  isInstalled();
  shownAs = "fullscreen";
  expect(isInstalled()).toBe(false);
  shownAs = "standalone";
  isInstalled();
  shownAs = "fullscreen";
  expect(isInstalled()).toBe(true);
});
