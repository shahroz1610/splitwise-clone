import { crc32 } from "node:zlib";
import { receiptImage } from "../../scripts/receipt-image";

/** Stands for where a photo was taken, wherever a file format has room for it. */
export const SECRET = "GPS 52.5200 N 13.4050 E";

const latin = (text: string) => Buffer.from(text, "latin1");

export function jpegSegment(marker: number, data: Uint8Array) {
  const length = data.length + 2;
  return Buffer.concat([Buffer.from([0xff, marker, length >> 8, length & 0xff]), data]);
}

/** Exif data as a phone writes it: to be turned a quarter clockwise, and where it was. */
export const EXIF = jpegSegment(
  0xe1,
  Buffer.concat([latin("Exif\0\0MM\0*"), Buffer.from([0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]), latin(SECRET)]),
);

/** Put segments right after the start of a JPEG. */
export const withSegments = (jpeg: Uint8Array, ...segments: Uint8Array[]) => Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);

/** Not a picture anyone could look at, but put together like one: two scans, with an escaped FF and a restart marker in the first. */
export const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  jpegSegment(0xdb, latin("tables")),
  jpegSegment(0xc2, latin("frame")),
  jpegSegment(0xda, latin("scan")),
  Buffer.from([1, 0xff, 0x00, 0xe1, 2, 0xff, 0xd0, 3]),
  jpegSegment(0xc4, latin("more tables")),
  jpegSegment(0xda, latin("scan")),
  Buffer.from([4, 5, 0xff, 0xd9]),
]);

export function pngChunk(type: string, data: string) {
  const body = latin(type + data);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

export const PNG = Buffer.from(receiptImage(40, 60));
/** Put chunks right after the header of a PNG. */
export const withChunks = (png: Uint8Array, ...chunks: Uint8Array[]) => Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)]);

export function webp(...chunks: [type: string, data: string][]) {
  const parts = chunks.map(([type, data]) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    return Buffer.concat([latin(type), size, latin(data), Buffer.alloc(data.length % 2)]);
  });
  const body = Buffer.concat([latin("WEBP"), ...parts]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([latin("RIFF"), size, body]);
}
