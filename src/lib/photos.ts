/** How many photos an expense can have. The database enforces the same number. */
export const MAX_PHOTOS = 5;

/** The biggest file the server takes. Vercel stops at 4.5 MB, for what's sent and for what's received. */
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

/** The size a picture gets so that its long side is at most `max`. Small ones stay as they are. */
export function fitWithin(width: number, height: number, max: number) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
