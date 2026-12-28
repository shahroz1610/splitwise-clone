/** How many photos an expense can have. The database enforces the same number. */
export const MAX_PHOTOS = 5;

/** The biggest file the server takes. Vercel stops at 4.5 MB, for what's sent and for what's received. */
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

/**
 * The most pixels the server takes. A phone needs 4 bytes for each to show the picture, however small the file is, so a few kilobytes
 * could freeze everyone who opens the expense. The app itself sends at most 2000 by 2000, so this is far more than it needs.
 */
export const MAX_PHOTO_PIXELS = 25_000_000;
export const MAX_PHOTO_SIDE = 8000;

/** A photo that's ready to upload. It keeps its id when it's sent again, so that it can't be added twice. */
export interface NewPhoto {
  id: string;
  blob: Blob;
}

export function newPhoto(blob: Blob): NewPhoto {
  // Like crypto.randomUUID, which browsers only have on https and localhost.
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { id: hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-"), blob };
}

/** The size a picture gets so that its long side is at most `max`. Small ones stay as they are. */
export function fitWithin(width: number, height: number, max: number) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
