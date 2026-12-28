import { encode } from "uqr";

/** A QR code as an SVG path in a square of `size` units, one for each module, with the empty border of four that scanners need. */
export function qrCode(text: string): { size: number; path: string } {
  const { data, size } = encode(text, { ecc: "M", border: 4 });
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
  return { size, path };
}

/** The same as a PNG file, black on white. */
export async function qrImage(text: string, name: string): Promise<File> {
  const { size, path } = qrCode(text);
  const scale = Math.ceil(800 / size);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * scale;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  context.fillStyle = "#000";
  context.fill(new Path2D(path));
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not make the picture.");
  return new File([blob], name, { type: "image/png" });
}
