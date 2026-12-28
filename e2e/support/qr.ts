import type { Page } from "@playwright/test";
import jsQR from "jsqr";

/** What a QR code in a PNG says, read the way it looks: not if it's light on dark, which many scanners can't read. Null if there's none. */
export async function readQr(page: Page, png: Buffer): Promise<string | null> {
  const { width, height, pixels } = await page.evaluate(async (base64) => {
    const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const { width, height } = picture;
    const context = new OffscreenCanvas(width, height).getContext("2d")!;
    context.drawImage(picture, 0, 0);
    return { width, height, pixels: Array.from(context.getImageData(0, 0, width, height).data) };
  }, png.toString("base64"));
  return jsQR(new Uint8ClampedArray(pixels), width, height, { inversionAttempts: "dontInvert" })?.data ?? null;
}
