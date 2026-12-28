import { expect, test } from "bun:test";
import { fitWithin, newPhoto } from "./photos";

test("photos are made smaller to fit, but never bigger, and keep their proportions", () => {
  expect(fitWithin(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 });
  expect(fitWithin(3024, 4032, 2000)).toEqual({ width: 1500, height: 2000 });
  expect(fitWithin(2000, 10, 2000)).toEqual({ width: 2000, height: 10 });
  expect(fitWithin(300, 200, 2000)).toEqual({ width: 300, height: 200 });
  // A very long, thin one still has something to it.
  expect(fitWithin(100_000, 10, 2000)).toEqual({ width: 2000, height: 1 });
});

test("each photo gets an id of its own, the way the server takes them", () => {
  const ids = Array.from({ length: 100 }, () => newPhoto(new Blob()).id);
  expect(new Set(ids).size).toBe(100);
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
});
