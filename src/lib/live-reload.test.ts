import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { liveReload } from "./live-reload";

/** By a clock that only goes on when it's told to. */
let now = 0;
const realNow = performance.now;
beforeEach(() => {
  now = 1000;
  jest.useFakeTimers();
  performance.now = () => now;
});
afterEach(() => {
  jest.useRealTimers();
  performance.now = realNow;
});
async function pass(ms: number) {
  for (let i = 0; i < ms; i += 50) {
    now += 50;
    jest.advanceTimersByTime(50);
    // For what waits for an answer.
    for (let n = 0; n < 5; n++) await Promise.resolve();
  }
}

/** Loading takes `takes` milliseconds, or as long as `loading` says. `loads` is when each began. */
function page(takes = 100) {
  const loads: number[] = [];
  let latest = { startedAt: 0, isUnderWay: false };
  const saving = { count: 0 };
  const loading = { takes };
  const reload = async () => {
    const load = { startedAt: now, isUnderWay: true };
    latest = load;
    loads.push(now);
    await new Promise<void>((resolve) => loading.takes < Number.POSITIVE_INFINITY && setTimeout(resolve, loading.takes));
    load.isUnderWay = false;
  };
  return { loads, loading, saving, reload, ...liveReload({ reload, latest: () => latest, isSaving: () => saving.count > 0 }) };
}

test("several changes together are loaded once", async () => {
  const { changed, loads } = page();
  changed();
  await pass(100);
  changed();
  changed();
  await pass(2000);
  expect(loads).toEqual([1300]);
});

test("not if the group was loaded since then anyway, but if that began before the change", async () => {
  const { changed, reload, loads } = page();
  changed();
  await pass(100);
  void reload();
  await pass(2000);
  expect(loads).toEqual([1100]);
  void reload();
  await pass(50);
  changed();
  await pass(2000);
  expect(loads).toEqual([1100, 3100, 3450]);
});

test("changes that keep coming don't keep it from ever being shown, and the last one is loaded as well", async () => {
  const { changed, loads } = page(1000);
  let isLoading = 0;
  for (let i = 0; i < 40; i++) {
    changed();
    await pass(100);
  }
  await pass(3000);
  for (let i = 1; i < loads.length; i++) if (loads[i] - loads[i - 1] < 1000) isLoading++;
  expect(isLoading).toBe(0);
  expect(loads.length).toBeWithin(3, 6);
  // The last change was at 4900.
  expect(loads.at(-1)).toBeGreaterThan(4900);
});

test("what's being saved here is loaded with its answer, and not once more before", async () => {
  const { changed, reload, saving, loads } = page();
  saving.count = 1;
  changed();
  await pass(1000);
  expect(loads).toEqual([]);
  void reload();
  saving.count = 0;
  await pass(2000);
  expect(loads).toEqual([2000]);
});

test("something that takes long to be saved doesn't hold up what others changed", async () => {
  const { changed, saving, loads } = page();
  saving.count = 1;
  changed();
  await pass(4000);
  expect(loads).toEqual([4000]);
});

test("nothing after the page is left", async () => {
  const { changed, stop, loads } = page();
  changed();
  stop();
  changed();
  await pass(2000);
  expect(loads).toEqual([]);
});

test("a load that never gets an answer is given up after half a minute, and then everything goes on as before", async () => {
  const { changed, loading, loads } = page();
  loading.takes = Number.POSITIVE_INFINITY;
  changed();
  await pass(1000);
  expect(loads).toEqual([1300]);
  loading.takes = 100;
  changed();
  await pass(29_000);
  expect(loads).toEqual([1300]);
  await pass(1000);
  expect(loads).toHaveLength(2);
  expect(loads[1]).toBeWithin(31_300, 31_700);
  await pass(5000);
  expect(loads).toHaveLength(2);
  changed();
  await pass(1000);
  expect(loads[2]).toBe(37_300);
});

test("nor does it matter any more once the group was loaded by something else", async () => {
  const { changed, reload, loading, loads } = page();
  loading.takes = Number.POSITIVE_INFINITY;
  changed();
  await pass(1000);
  loading.takes = 100;
  void reload();
  await pass(1000);
  expect(loads).toEqual([1300, 2000]);
  changed();
  await pass(1000);
  expect(loads).toEqual([1300, 2000, 3300]);
});

test("a slow load that something else began isn't put aside, and there's one more after it", async () => {
  const { changed, reload, loading, loads } = page(8000);
  void reload();
  await pass(1000);
  loading.takes = 100;
  changed();
  await pass(3000);
  changed();
  await pass(3900);
  expect(loads).toEqual([1000]);
  await pass(5000);
  expect(loads).toHaveLength(2);
  expect(loads[1]).toBeWithin(9000, 9400);
});
