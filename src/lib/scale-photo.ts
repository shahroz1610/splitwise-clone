import { fitWithin } from "./photos";

/** What a photo should end up below, so that it uploads quickly and storage lasts. */
const TARGET_BYTES = 1.5 * 1024 * 1024;
/** Tried in this order until one is small enough. The last one always is. */
const ATTEMPTS = [
  { side: 2000, quality: 0.85 },
  { side: 2000, quality: 0.7 },
  { side: 2000, quality: 0.5 },
  { side: 1400, quality: 0.5 },
];

/** Draw a photo again as a JPEG that's small enough to send. Only the picture is kept, so not where it was taken either. */
export async function scalePhoto(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new Error(
        /\.hei[cf]$/i.test(file.name) || /hei[cf]/i.test(file.type)
          ? `This browser can't open “${file.name}”, because it's in Apple's HEIC format. Choose a JPEG, or add it from an iPhone or in Safari.`
          : `“${file.name}” isn't a photo this browser can open.`,
      );
    });
    let blob: Blob | null = null;
    for (const { side, quality } of ATTEMPTS) {
      blob = await draw(image, side, quality);
      if (blob && blob.size <= TARGET_BYTES) break;
    }
    if (!blob) throw new Error(`“${file.name}” is too big for this device to prepare.`);
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function draw(image: HTMLImageElement, side: number, quality: number) {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, fitWithin(image.naturalWidth, image.naturalHeight, side));
  const context = canvas.getContext("2d");
  if (!context) return null;
  // JPEG has no transparency, and would show it as black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}
