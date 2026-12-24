import { expect, test } from "bun:test";
import { EXIF, JPEG, jpegSegment, PNG, pngChunk, SECRET, webp, withChunks, withSegments } from "../../e2e/support/images";
import { cleanImage } from "./image-file";

const text = (s: string) => Buffer.from(s, "latin1");
/** The cleaned file, as a Buffer so that a difference is readable. */
const cleaned = (bytes: Uint8Array) => Buffer.from(cleanImage(bytes)!.bytes);

test("clean pictures come out as they were, with their real type", () => {
  const still = webp(["VP8 ", "odd"]);
  expect(cleanImage(JPEG)!.type).toBe("image/jpeg");
  expect(cleanImage(PNG)!.type).toBe("image/png");
  expect(cleanImage(still)!.type).toBe("image/webp");
  for (const bytes of [JPEG, PNG, still]) expect(cleaned(bytes)).toEqual(Buffer.from(bytes));
});

test("a JPEG loses everything that isn't needed for drawing it", () => {
  const profile = jpegSegment(0xe2, text("ICC_PROFILE\0\x01\x01colours"));
  const adobe = jpegSegment(0xee, text("Adobe\0d"));
  const extras = [EXIF, jpegSegment(0xe0, text(`JFIF\0${SECRET}`)), jpegSegment(0xe2, text(`MPF\0${SECRET}`)), jpegSegment(0xed, text(SECRET)), jpegSegment(0xfe, text(SECRET))];
  const file = Buffer.concat([withSegments(JPEG, ...extras, profile, Buffer.from([0xff]), adobe), withSegments(JPEG, EXIF)]);
  expect(file.toString("latin1")).toContain(SECRET);
  expect(cleaned(file)).toEqual(withSegments(JPEG, profile, adobe));
  // Between two scans too.
  const second = JPEG.lastIndexOf(jpegSegment(0xda, text("scan")));
  expect(cleaned(Buffer.concat([JPEG.subarray(0, second), EXIF, JPEG.subarray(second)]))).toEqual(JPEG);
});

test("so does a PNG", () => {
  const profile = pngChunk("iCCP", "colours");
  const extras = ["eXIf", "tEXt", "zTXt", "iTXt", "tIME", "prVt"].map((type) => pngChunk(type, SECRET));
  expect(cleaned(Buffer.concat([withChunks(PNG, ...extras, profile), text(SECRET)]))).toEqual(withChunks(PNG, profile));
});

test("and a WebP, which also says what's in it", () => {
  const header = (flags: number) => `${String.fromCharCode(flags)}\0\0\0\x01\0\0\x01\0\0`;
  const file = webp(["VP8X", header(0x3c)], ["ICCP", "colours"], ["ALPH", "a"], ["VP8 ", "picture"], ["EXIF", SECRET], ["XMP ", SECRET], ["ABCD", SECRET]);
  expect(cleaned(Buffer.concat([file, text(SECRET)]))).toEqual(webp(["VP8X", header(0x30)], ["ICCP", "colours"], ["ALPH", "a"], ["VP8 ", "picture"]));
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
  for (const [name, whole] of Object.entries({ JPEG, PNG, webp: webp(["VP8L", "picture"]) })) {
    for (let length = 0; length < whole.length; length++) expect(cleanImage(whole.subarray(0, length)), `${length} bytes of ${name}`).toBeNull();
  }
});
