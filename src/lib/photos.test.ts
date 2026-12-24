import { expect, test } from "bun:test";
import { fitWithin } from "./photos";

test("photos are made smaller to fit, but never bigger, and keep their proportions", () => {
  expect(fitWithin(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 });
  expect(fitWithin(3024, 4032, 2000)).toEqual({ width: 1500, height: 2000 });
  expect(fitWithin(2000, 10, 2000)).toEqual({ width: 2000, height: 10 });
  expect(fitWithin(300, 200, 2000)).toEqual({ width: 300, height: 200 });
  // A very long, thin one still has something to it.
  expect(fitWithin(100_000, 10, 2000)).toEqual({ width: 2000, height: 1 });
});
