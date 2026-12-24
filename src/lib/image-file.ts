/**
 * Checks and cleans pictures by what's in the file, not by what it's said to be. Everything a browser doesn't need for drawing it
 * is left out, because phones store where and when a photo was taken in there, and what comes after the picture is cut off.
 */

export interface ImageFile {
  type: "image/jpeg" | "image/png" | "image/webp";
  bytes: Uint8Array;
}

/** The picture without its metadata, or null if it's not a complete JPEG, PNG or (still) WebP file. */
export function cleanImage(bytes: Uint8Array): ImageFile | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = jpegParts(bytes, view);
  if (parts) return { type: "image/jpeg", bytes: join(parts) };
  const chunks = pngParts(bytes, view);
  if (chunks) return { type: "image/png", bytes: join(chunks) };
  const webp = webpParts(bytes, view);
  if (webp) return { type: "image/webp", bytes: join(webp) };
  return null;
}

function join(parts: Uint8Array[]) {
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** Whether these characters are in the file at this place. */
function has(bytes: Uint8Array, at: number, text: string) {
  return at + text.length <= bytes.length && [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
}

function jpegParts(bytes: Uint8Array, view: DataView): Uint8Array[] | null {
  if (!has(bytes, 0, "\xff\xd8\xff")) return null;
  const kept = [bytes.subarray(0, 2)];
  let [frame, scan] = [false, false];
  let at = 2;
  while (at + 2 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++; // padding
      continue;
    }
    if (marker === 0xd9) return frame && scan ? [...kept, bytes.subarray(at, at + 2)] : null;
    if (at + 4 > bytes.length || view.getUint16(at + 2) < 2) return null;
    let end = at + 2 + view.getUint16(at + 2);
    if (end > bytes.length) return null;
    // C0 to CF start a frame, except for three of them.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) frame = true;
    if (marker === 0xda) {
      scan = true;
      // The picture itself follows, up to the next marker. FF 00 is a plain FF in it, and D0 to D7 are part of it.
      while (end < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && !(bytes[end + 1] >= 0xd0 && bytes[end + 1] <= 0xd7))) end++;
    }
    // Apps put what they like in E0 to EF, and FE is a comment. Only colour profiles and how colours are stored matter for drawing.
    const extra = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
    if (!extra || (marker === 0xe2 && has(bytes, at + 4, "ICC_PROFILE\0")) || (marker === 0xee && has(bytes, at + 4, "Adobe"))) kept.push(bytes.subarray(at, end));
    at = end;
  }
  return null;
}

const PNG_CHUNKS = ["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "sBIT", "pHYs"];

function pngParts(bytes: Uint8Array, view: DataView): Uint8Array[] | null {
  if (!has(bytes, 0, "\x89PNG\r\n\x1a\n") || !has(bytes, 12, "IHDR")) return null;
  const kept = [bytes.subarray(0, 8)];
  let data = false;
  for (let at = 8; at + 12 <= bytes.length; ) {
    const end = at + 12 + view.getUint32(at);
    if (end > bytes.length) return null;
    if (PNG_CHUNKS.some((name) => has(bytes, at + 4, name))) kept.push(bytes.subarray(at, end));
    if (has(bytes, at + 4, "IDAT")) data = true;
    if (has(bytes, at + 4, "IEND")) return data ? kept : null;
    at = end;
  }
  return null;
}

const WEBP_CHUNKS = ["VP8 ", "VP8L", "ALPH", "ICCP"];

function webpParts(bytes: Uint8Array, view: DataView): Uint8Array[] | null {
  if (!has(bytes, 0, "RIFF") || !has(bytes, 8, "WEBP")) return null;
  const kept: Uint8Array[] = [];
  let data = false;
  const fileEnd = 8 + view.getUint32(4, true);
  if (fileEnd > bytes.length) return null;
  for (let at = 12; at + 8 <= fileEnd; ) {
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    if (end > fileEnd) return null;
    if (has(bytes, at, "VP8X") && size >= 10) {
      const header = bytes.slice(at, end);
      // Which kinds of chunks there are. Of these, only a colour profile and transparency are kept.
      header[8] &= 0x30;
      kept.push(header);
    } else if (WEBP_CHUNKS.some((name) => has(bytes, at, name))) {
      kept.push(bytes.subarray(at, end));
      if (has(bytes, at, "VP8")) data = true;
    }
    at = end;
  }
  if (!data) return null;
  const header = bytes.slice(0, 12);
  new DataView(header.buffer).setUint32(4, 4 + kept.reduce((sum, p) => sum + p.length, 0), true);
  return [header, ...kept];
}
