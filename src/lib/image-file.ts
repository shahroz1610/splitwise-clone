/**
 * Checks and cleans pictures by what's in the file, not by what it's said to be. Everything a browser doesn't need for drawing it
 * is left out, because phones store where and when a photo was taken in there, and what comes after the picture is cut off.
 */

export interface ImageFile {
  type: "image/jpeg" | "image/png" | "image/webp";
  bytes: Uint8Array;
  /** What a browser will make room for, as the file says it. */
  width: number;
  height: number;
}

/** The parts of a file to keep, and the size of the picture. */
interface Kept {
  parts: Uint8Array[];
  width: number;
  height: number;
}

/** The picture without its metadata, or null if it's not a complete JPEG, PNG or (still) WebP file. */
export function cleanImage(bytes: Uint8Array): ImageFile | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const [type, read] of [
    ["image/jpeg", readJpeg],
    ["image/png", readPng],
    ["image/webp", readWebp],
  ] as const) {
    const kept = read(bytes, view);
    if (kept && kept.width > 0 && kept.height > 0) return { type, bytes: join(kept.parts), width: kept.width, height: kept.height };
  }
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

/** Frames browsers can show: baseline, extended and progressive, and the last two with arithmetic coding. */
const JPEG_FRAMES = [0xc0, 0xc1, 0xc2, 0xc9, 0xca];
/** Huffman and arithmetic coding tables, quantization tables, and how often there's a restart marker. */
const JPEG_TABLES = [0xc4, 0xcc, 0xdb, 0xdd];
/** The one every JPEG file can start with, without a thumbnail. That it's there says how to read the colours. */
const JFIF = Uint8Array.from("\xff\xe0\x00\x10JFIF\0\x01\x01\0\0\x01\0\x01\0\0", (c) => c.charCodeAt(0));

/** What to keep of a segment that belongs to an app or standard, as opposed to the picture. */
function appSegment(bytes: Uint8Array, at: number, end: number): Uint8Array | null {
  const marker = bytes[at + 1];
  // Browsers don't take a shorter one for JFIF either.
  if (marker === 0xe0 && has(bytes, at + 4, "JFIF\0") && end - at >= JFIF.length) return JFIF;
  if (marker === 0xe2 && has(bytes, at + 4, "ICC_PROFILE\0")) return bytes.subarray(at, end);
  // How the colours are stored, which CMYK can't do without. It's always this long, and there could be something after it.
  if (marker === 0xee && has(bytes, at + 4, "Adobe") && end - at >= 16) return Uint8Array.of(0xff, 0xee, 0, 14, ...bytes.subarray(at + 4, at + 16));
  return null;
}

function readJpeg(bytes: Uint8Array, view: DataView): Kept | null {
  if (!has(bytes, 0, "\xff\xd8\xff")) return null;
  const parts = [bytes.subarray(0, 2)];
  let size: { width: number; height: number } | null = null;
  let scan = false;
  let at = 2;
  while (at + 2 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++; // padding
      continue;
    }
    if (marker === 0xd9) return size && scan ? { parts: [...parts, bytes.subarray(at, at + 2)], ...size } : null;
    if (at + 4 > bytes.length || view.getUint16(at + 2) < 2) return null;
    let end = at + 2 + view.getUint16(at + 2);
    if (end > bytes.length) return null;
    if (JPEG_FRAMES.includes(marker)) {
      // There can only be one, so that it's sure which size counts.
      if (size || end - at < 9) return null;
      size = { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
      parts.push(bytes.subarray(at, end));
    } else if (marker === 0xda) {
      scan = true;
      // The picture itself follows, up to the next marker. FF 00 is a plain FF in it, and D0 to D7 are part of it.
      while (end < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && !(bytes[end + 1] >= 0xd0 && bytes[end + 1] <= 0xd7))) end++;
      parts.push(bytes.subarray(at, end));
    } else {
      const kept = JPEG_TABLES.includes(marker) ? bytes.subarray(at, end) : appSegment(bytes, at, end);
      // One JFIF is enough.
      if (kept && !(kept === JFIF && parts.includes(JFIF))) parts.push(kept);
    }
    at = end;
  }
  return null;
}

const PNG_CHUNKS = ["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "sBIT", "pHYs"];

function readPng(bytes: Uint8Array, view: DataView): Kept | null {
  if (!has(bytes, 0, "\x89PNG\r\n\x1a\n") || !has(bytes, 12, "IHDR") || bytes.length < 33) return null;
  const parts = [bytes.subarray(0, 8)];
  let data = false;
  for (let at = 8; at + 12 <= bytes.length; ) {
    const end = at + 12 + view.getUint32(at);
    if (end > bytes.length) return null;
    // A second size would make it unclear which one counts.
    if (at > 8 && has(bytes, at + 4, "IHDR")) return null;
    if (PNG_CHUNKS.some((name) => has(bytes, at + 4, name))) parts.push(bytes.subarray(at, end));
    if (has(bytes, at + 4, "IDAT")) data = true;
    if (has(bytes, at + 4, "IEND")) return data ? { parts, width: view.getUint32(16), height: view.getUint32(20) } : null;
    at = end;
  }
  return null;
}

/** The size of the picture in a "VP8 " (lossy) or "VP8L" (lossless) chunk, whose data starts at `at`. */
function webpSize(bytes: Uint8Array, view: DataView, at: number, end: number) {
  if (has(bytes, at - 8, "VP8 ") && at + 10 <= end && has(bytes, at + 3, "\x9d\x01\x2a"))
    return { width: view.getUint16(at + 6, true) & 0x3fff, height: view.getUint16(at + 8, true) & 0x3fff };
  if (has(bytes, at - 8, "VP8L") && at + 5 <= end && bytes[at] === 0x2f) {
    const bits = view.getUint32(at + 1, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

function readWebp(bytes: Uint8Array, view: DataView): Kept | null {
  if (!has(bytes, 0, "RIFF") || !has(bytes, 8, "WEBP") || bytes.length < 12) return null;
  const parts: Uint8Array[] = [];
  let picture: { width: number; height: number } | null = null;
  let canvas: { width: number; height: number } | null = null;
  const fileEnd = 8 + view.getUint32(4, true);
  if (fileEnd > bytes.length) return null;
  for (let at = 12; at + 8 <= fileEnd; ) {
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    if (end > fileEnd) return null;
    if (has(bytes, at, "VP8X")) {
      // A second one would make it unclear which size counts.
      if (canvas || size !== 10) return null;
      const header = bytes.slice(at, end);
      // Which kinds of chunks there are. Of these, only a colour profile and transparency are kept.
      header[8] &= 0x30;
      parts.push(header);
      canvas = { width: (view.getUint32(at + 12, true) & 0xffffff) + 1, height: (view.getUint32(at + 14, true) >>> 8) + 1 };
    } else if (has(bytes, at, "VP8 ") || has(bytes, at, "VP8L")) {
      if (picture) return null;
      picture = webpSize(bytes, view, at + 8, at + 8 + size);
      if (!picture) return null;
      parts.push(bytes.subarray(at, end));
    } else if (has(bytes, at, "ALPH") || has(bytes, at, "ICCP")) parts.push(bytes.subarray(at, end));
    at = end;
  }
  if (!picture) return null;
  const header = bytes.slice(0, 12);
  new DataView(header.buffer).setUint32(4, 4 + parts.reduce((sum, p) => sum + p.length, 0), true);
  // They should be the same. If they aren't, it's up to the browser which one it makes room for.
  return { parts: [header, ...parts], width: Math.max(picture.width, canvas?.width ?? 0), height: Math.max(picture.height, canvas?.height ?? 0) };
}
