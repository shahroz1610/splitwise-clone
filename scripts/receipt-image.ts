import { crc32, deflateSync } from "node:zlib";

function chunk(type: string, data: Uint8Array) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A PNG that looks like a receipt from far away, for the seed and the tests: paper with lines of "text" and a price after each. */
export function receiptImage(width = 600, height = 900): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0], 8); // 8 bits per pixel, greyscale
  // Each row starts with a byte that says how it's compressed: 0 is not at all.
  const pixels = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const line = Math.floor((y / height) * 30);
    const inLine = line > 2 && line < 27 && line % 2 === 1 && ((y / height) * 30) % 1 < 0.6;
    for (let x = 0; x < width; x++) {
      const at = x / width;
      const ink = inLine && ((at > 0.1 && at < 0.4 + ((line * 7) % 5) * 0.05) || (at > 0.75 && at < 0.9));
      pixels[y * (width + 1) + 1 + x] = ink ? 60 : 245;
    }
  }
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
