import { expect, test } from "bun:test";
import jsQR from "jsqr";
import { qrCode } from "./qr";
import { upiLink } from "./upi";

/** Read a code with a decoder that has nothing to do with what made it. `dark` and `light` are the brightness of its modules. */
function scan(text: string, { dark = 0, light = 255 } = {}) {
  const { size, path } = qrCode(text);
  const scale = 4;
  const width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(light);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let i = 0; i < scale; i++) {
      const from = ((Number(y) * scale + i) * width + Number(x) * scale) * 4;
      pixels.fill(dark, from, from + scale * 4);
    }
  }
  return jsQR(pixels, width, width, { inversionAttempts: "dontInvert" })?.data;
}

test.each([
  "upi://pay?pa=ab@upi&pn=A&am=0.01&cu=INR",
  upiLink({ upiId: "anna@examplebank", name: "Anna", cents: 12345, note: "Goa trip" })!,
  upiLink({ upiId: `${"a.b-c_d".repeat(13)}@examplebank`.slice(-100), name: "x".repeat(60), cents: 1e13, note: "y".repeat(300) })!,
  // The longest there is: every letter becomes nine characters.
  upiLink({ upiId: `${"9".repeat(88)}@examplebank`, name: "अ".repeat(60), cents: 1e13, note: "ह".repeat(300) })!,
])("a code can be read again: %s", (link) => {
  expect(scan(link)).toBe(link);
});

test("every length up to 300 characters can be read again", () => {
  for (let n = 1; n <= 300; n += 7) {
    const text = `upi://pay?${"aB3&=%.".repeat(50)}`.slice(0, n);
    expect(scan(text)).toBe(text);
  }
});

test("it has an empty border of four modules on all sides", () => {
  const { size, path } = qrCode("upi://pay");
  const places = [...path.matchAll(/M(\d+) (\d+)/g)].flatMap(([, x, y]) => [Number(x), Number(y)]);
  expect([Math.min(...places), Math.max(...places)]).toEqual([4, size - 5]);
});

test("the wrong way round, it's not the same code", () => {
  expect(scan("upi://pay", { dark: 255, light: 0 })).toBeUndefined();
});
