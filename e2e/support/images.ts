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

/** The start of a progressive picture of this size. */
export const jpegFrame = (width: number, height: number) => jpegSegment(0xc2, Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 0]));

/** Not a picture anyone could look at, but put together like one: two scans, with an escaped FF and a restart marker in the first. */
export const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  jpegSegment(0xdb, latin("tables")),
  jpegFrame(300, 200),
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

/** The start of a lossy picture in a WebP, and of a lossless one. */
export const vp8 = (width: number, height: number) => String.fromCharCode(0, 0, 0, 0x9d, 0x01, 0x2a, width & 0xff, width >> 8, height & 0xff, height >> 8);
export function vp8l(width: number, height: number) {
  const bits = Buffer.alloc(4);
  bits.writeUInt32LE((width - 1) | ((height - 1) << 14));
  return `\x2f${bits.toString("latin1")}`;
}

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

/** Real pictures of 16 by 16 pixels in every kind of JPEG, without metadata. Made with libjpeg-turbo, and the CMYK one with macOS. */
export const REAL_JPEGS: Record<string, Uint8Array> = Object.fromEntries(
  Object.entries({
    "baseline, with restart markers":
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/90ABAAB/9oADAMBAAIRAxEAPwDA0XTvu/LXeaXax28fmSkKqjJJ4wO5rL0q0EYX5csegqHXNQEztaxs4hgJ87sHYfwj6H8z9AaWIqWn7GlrL8F/weyFg6csRO17Jat9kf/Z",
    progressive:
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wgARCAAQABADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABQIE/8QAFAEBAAAAAAAAAAAAAAAAAAAAAf/aAAwDAQACEAMQAAABPeywH//EABgQAAMBAQAAAAAAAAAAAAAAAAACAwER/9oACAEBAAEFAozJLi5JeF6dP//EABcRAAMBAAAAAAAAAAAAAAAAAAABAwL/2gAIAQMBAT8Bjl0Z/8QAGREAAQUAAAAAAAAAAAAAAAAAAgADEiEx/9oACAECAQE/AXCuA6v/xAAZEAACAwEAAAAAAAAAAAAAAAAAARARMRL/2gAIAQEABj8CLccrFp//xAAaEAADAQADAAAAAAAAAAAAAAAAASExEVGh/9oACAEBAAE/IcoYgSIpTktz976P/9oADAMBAAIAAwAAABD/AP/EABgRAQEAAwAAAAAAAAAAAAAAAAERACFR/9oACAEDAQE/EIGwNrwz/8QAGhEAAQUBAAAAAAAAAAAAAAAAAQARMVGh4f/aAAgBAgEBPxBibgdoL//EABwQAQABBAMAAAAAAAAAAAAAAAEAETFBcSFRkf/aAAgBAQABPxCJUCAqrxQywxcViAIVegWGn10M/9k=",
    "arithmetic coding":
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//yQARCAAQABADASIAAhEBAxEB/8wACgAQEAUBEBEF/9oADAMBAAIRAxEAPwD/ACX9KPmkSoKX3IyzOXF7x3BuSlj6vk6xuiiTa1ii7Ya7lv7xKsef7UZfAQr3i+fFZLdhXTJidl4IZIzX/f8AgMfz3B+9mlsgqyeeOWmU836hJQQBFj9jI63/2Q==",
    "progressive with arithmetic coding":
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//ygARCAAQABADASIAAhEBAxEB/8wABgAQARD/2gAMAwEAAhADEAAAAf4wCB5h2P/MAAQQBf/aAAgBAQABBQITkECuvNjj9U5C/8wABBEF/9oACAEDAQE/AROR+MT/zAAEEQX/2gAIAQIBAT8BQ4ZXtYT/zAAEEAX/2gAIAQEABj8C+s1+0AH/zAAEEAX/2gAIAQEAAT8hqBYj0pcBtNuXVXjU7P/aAAwDAQACAAMAAAAQ/v/MAAQRBf/aAAgBAwEBPxBZPz4p3cD/zAAEEQX/2gAIAQIBAT8Qc/1x2BD1q4D/zAAEEAX/2gAIAQEAAT8QHzlV297BlOOtQE2hYCLfB1K6S9wb+rK4/9k=",
    RGB: "/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAIBgYHBgUIBwcHCQkICgwUDQwLCwwZEhMPFB0aHx4dGhwcICQuJyAiLCMcHCg3KSwwMTQ0NB8nOT04MjwuMzQy/8AAEQgAEAAQA1IRAEcRAEIRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAAwDUgBHAEIAAD8A8+8L2H3OK4/wvoP3PkrB8L+Efufu/wBK9o8L2H3OK9l8P6RDa27XFw8cMESF5JJGCqigZJJPAAHOa9Eu7vRfAmlwX2sGQmV9kNtAoaWY8Z2gkDABySSAOB1IB8/8L2H3OKy/C+g/c+Sq/iXX7HwBpcaJFHc61cJm1tD0A6eZJjkID26sRgYwSvrFpdWfh7QrrV79tlraRGV8EAtjoq5IBYnAAzySBXHfE3xV/bWojwrpLzpY2MrJft91biZSBtxjJVCD1OC3OPlVj52INU8X66+r6u/m3EmAqqMJEg6Ig7KMn8ySSSSf/9k=",
    CMYK: "/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAwMEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/8AAFAgAEAAQBAERAAIRAQMRAQQRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EAQACAAMABAAAPwD86vhBoN5428W2v9sx+bNIcSPgAYA4xjgcVxHhL4VxappcGt6qn+nD7x9s4UYHH3cdK+s/D/hvXtG1D7J4SydMflIz13H7xLN83Lc8mv0A+Bvw8Tw/EUs1IgbkZ6+5Ofev22/Z78F3fh7Wjb+HoTIgQZGMHaR8zfiPyFfrd4P8G6Vb+HlvtZYRwoM5Y7QAOpJPSuz8Q+KNG+GsTeIvFE6nUsZC/wB1f4unX5f09q+8vkhQu5wByTXwb8BfAEGjQ2fkWxkv5uFB52gf41y3wh+Ghit1lvxuhHQeprb+OnxpsPBG3RtAQPrEozGuOFXux7fQd6SKCKPiNcV+ythf+Dv2c/hXe/E7xvLIun2iLLqEyqXYEnaqKvUhHOCB95jnBwDX5lftefHebxJrT/DrwsxFjZsRcY+UTSxnmNeM7YSD1+Vn5CnYjN+Xvgb4e3Px41zUj4r1GRL63J3Iy4WUq2DGDjCrDhckDDu/3CsQZ+PeX+07jemTDEzDHAEki8fXEbA9eCwzjCqx/9k=",
  }).map(([name, base64]) => [name, Buffer.from(base64, "base64")]),
);
