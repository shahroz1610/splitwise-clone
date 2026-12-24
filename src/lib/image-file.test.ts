import { expect, test } from "bun:test";
import { EXIF, JPEG, jpegFrame, jpegSegment, PNG, pngChunk, REAL_JPEGS, SECRET, vp8, vp8l, webp, withChunks, withSegments } from "../../e2e/support/images";
import { cleanImage } from "./image-file";

const text = (s: string) => Buffer.from(s, "latin1");
/** The cleaned file, as a Buffer so that a difference is readable. */
const cleaned = (bytes: Uint8Array) => Buffer.from(cleanImage(bytes)!.bytes);

test("clean pictures come out as they were, with their real type", () => {
  const still = webp(["VP8 ", `${vp8(30, 20)}x`]);
  expect(cleanImage(JPEG)!.type).toBe("image/jpeg");
  expect(cleanImage(PNG)!.type).toBe("image/png");
  expect(cleanImage(still)!.type).toBe("image/webp");
  for (const bytes of [JPEG, PNG, still]) expect(cleaned(bytes)).toEqual(Buffer.from(bytes));
});

test("a JPEG loses everything that isn't needed for drawing it", () => {
  const profile = jpegSegment(0xe2, text("ICC_PROFILE\0\x01\x01colours"));
  const adobe = jpegSegment(0xee, text("Adobe\0d\0\0\0\0\x01"));
  const jfif = jpegSegment(0xe0, text("JFIF\0\x01\x01\0\0\x01\0\x01\0\0"));
  const adobeAndMore = jpegSegment(0xee, text(`Adobe\0d\0\0\0\0\x01${SECRET}`));
  // Every segment there could be that isn't part of the picture, also ones no one uses yet.
  const unknown = [0x01, 0x02, 0x4f, 0xbf, 0xc8, 0xdc, 0xde, 0xdf, 0xe3, 0xef, 0xf0, 0xf7, 0xfd].map((marker) => jpegSegment(marker, text(SECRET)));
  const extras = [
    ...unknown,
    EXIF,
    jpegSegment(0xe0, text(`JFXX\0${SECRET}`)),
    jpegSegment(0xe2, text(`MPF\0${SECRET}`)),
    jpegSegment(0xed, text(SECRET)),
    jpegSegment(0xfe, text(SECRET)),
  ];
  const file = Buffer.concat([withSegments(JPEG, jpegSegment(0xe0, text(`JFIF\0${SECRET}`)), ...extras, profile, Buffer.from([0xff]), adobeAndMore), withSegments(JPEG, EXIF)]);
  expect(file.toString("latin1")).toContain(SECRET);
  expect(cleaned(file)).toEqual(withSegments(JPEG, jfif, profile, adobe));
  // Between two scans too.
  const second = JPEG.lastIndexOf(jpegSegment(0xda, text("scan")));
  expect(cleaned(Buffer.concat([JPEG.subarray(0, second), EXIF, JPEG.subarray(second)]))).toEqual(JPEG);
});

test("cleaning never makes a JPEG bigger, whatever it's padded with", () => {
  const jfif = (data = "\x01\x01\0\0\x01\0\x01\0\0") => jpegSegment(0xe0, text(`JFIF\0${data}`));
  expect(cleaned(withSegments(JPEG, jfif(), jfif(), jfif(SECRET)))).toEqual(withSegments(JPEG, jfif()));
  // Too short to be one: writing it out in full would add bytes.
  expect(cleaned(withSegments(JPEG, ...Array(1000).fill(jfif(""))))).toEqual(JPEG);
  expect(cleaned(withSegments(JPEG, jfif("\x01"), jfif()))).toEqual(withSegments(JPEG, jfif()));
});

test.each(Object.entries(REAL_JPEGS))("a real JPEG (%s) keeps every byte that's needed to decode it, colour profile included", (_kind, jpeg) => {
  const profile = jpegSegment(0xe2, text("ICC_PROFILE\0\x01\x01colours"));
  // After the first segment, because that's what says how to read the colours.
  const first = 2 + 2 + ((jpeg[4] << 8) | jpeg[5]);
  const insert = (...segments: Uint8Array[]) => Buffer.concat([jpeg.subarray(0, first), ...segments, jpeg.subarray(first)]);
  expect(cleaned(jpeg)).toEqual(Buffer.from(jpeg));
  expect(cleaned(insert(EXIF, profile, jpegSegment(0xfe, text(SECRET))))).toEqual(insert(profile));
  expect(cleanImage(jpeg)).toMatchObject({ width: 16, height: 16 });
});

test("the size comes from the file", () => {
  const size = (bytes: Uint8Array) => {
    const image = cleanImage(bytes);
    return image && [image.width, image.height];
  };
  const jpeg = (...frames: Uint8Array[]) => Buffer.concat([JPEG.subarray(0, 2), ...frames, JPEG.subarray(JPEG.lastIndexOf(jpegSegment(0xc4, text("more tables"))))]);
  const canvas = (width: number, height: number) => {
    const bytes = Buffer.alloc(10);
    bytes.writeUIntLE(width - 1, 4, 3);
    bytes.writeUIntLE(height - 1, 7, 3);
    return bytes.toString("latin1");
  };
  expect(size(JPEG)).toEqual([300, 200]);
  expect(size(jpeg(jpegFrame(65535, 65000)))).toEqual([65535, 65000]);
  expect(size(PNG)).toEqual([40, 60]);
  expect(size(webp(["VP8 ", vp8(16383, 5000)]))).toEqual([16383, 5000]);
  expect(size(webp(["VP8L", vp8l(16384, 16383)]))).toEqual([16384, 16383]);
  // Whichever is bigger, if the outside doesn't match the inside.
  expect(size(webp(["VP8X", canvas(16_777_216, 70_000)], ["VP8 ", vp8(2, 2)]))).toEqual([16_777_216, 70_000]);
  expect(size(webp(["VP8X", canvas(2, 2)], ["VP8 ", vp8(9000, 9001)]))).toEqual([9000, 9001]);
  // Nothing that's empty, or that says two sizes.
  expect(size(jpeg(jpegFrame(300, 0)))).toBeNull();
  expect(size(jpeg(jpegFrame(300, 200), jpegFrame(9000, 9000)))).toBeNull();
  expect(size(withChunks(PNG, PNG.subarray(8, 33)))).toBeNull();
  expect(size(webp(["VP8 ", vp8(2, 2)], ["VP8 ", vp8(9000, 9000)]))).toBeNull();
  expect(size(webp(["VP8X", canvas(2, 2)], ["VP8X", canvas(9000, 9000)], ["VP8 ", vp8(2, 2)]))).toBeNull();
  expect(size(webp(["VP8X", canvas(9000, 9000)], ["VP8 ", vp8(2, 2)], ["VP8X", canvas(2, 2)]))).toBeNull();
  expect(size(webp(["VP8 ", "not a picture"]))).toBeNull();
});

test("so does a PNG", () => {
  const profile = pngChunk("iCCP", "colours");
  const extras = ["eXIf", "tEXt", "zTXt", "iTXt", "tIME", "prVt"].map((type) => pngChunk(type, SECRET));
  expect(cleaned(Buffer.concat([withChunks(PNG, ...extras, profile), text(SECRET)]))).toEqual(withChunks(PNG, profile));
});

test("and a WebP, which also says what's in it", () => {
  const header = (flags: number) => `${String.fromCharCode(flags)}\0\0\0\x01\0\0\x01\0\0`;
  const file = webp(["VP8X", header(0x3c)], ["ICCP", "colours"], ["ALPH", "a"], ["VP8 ", vp8(2, 2)], ["EXIF", SECRET], ["XMP ", SECRET], ["ABCD", SECRET]);
  expect(cleaned(Buffer.concat([file, text(SECRET)]))).toEqual(webp(["VP8X", header(0x30)], ["ICCP", "colours"], ["ALPH", "a"], ["VP8 ", vp8(2, 2)]));
});

test("anything else, or only part of a picture, is refused", () => {
  const refused: Record<string, Uint8Array> = {
    nothing: new Uint8Array(),
    svg: text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    html: text("<!doctype html><script>alert(1)</script>"),
    gif: text("GIF89a\x01\0\x01\0\0\0\0;"),
    heic: text("\0\0\0\x18ftypheic\0\0\0\0"),
    "html after the start of a jpeg": text("\xff\xd8\xff<script>alert(1)</script>"),
    "a jpeg without a picture": withSegments(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), EXIF),
    "a png without a picture": Buffer.concat([PNG.subarray(0, 33), pngChunk("IEND", "")]),
    "an animated webp": webp(["VP8X", "\x02\0\0\0\0\0\0\0\0\0"], ["ANIM", "123456"], ["ANMF", "frame"]),
  };
  for (const [name, bytes] of Object.entries(refused)) expect(cleanImage(bytes), name).toBeNull();
  for (const [name, whole] of Object.entries({ JPEG, PNG, webp: webp(["VP8L", vp8l(2, 2)]) })) {
    for (let length = 0; length < whole.length; length++) expect(cleanImage(whole.subarray(0, length)), `${length} bytes of ${name}`).toBeNull();
  }
});
