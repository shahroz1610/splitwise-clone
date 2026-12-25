import { randomInt } from "node:crypto";
import { receiptImage } from "../../scripts/receipt-image";
import { OPENROUTER_URL } from "./app";
import type { FakeReply, FakeRequest } from "./fake-openrouter";

type Line = [kind: string, name: string | null, amount: string | null, quantity?: string, unitPrice?: string];

/** What the model says about a receipt. In euros, and with its total, unless it's said otherwise. */
export const receipt = (lines: Line[], total: string | null, changes: object = {}) => ({
  answer: {
    photo: "one_receipt",
    merchant: "Trattoria Roma",
    date_printed: "14.03.2026",
    date: "2026-03-14",
    currency: "€",
    lines: lines.map(([kind, name, amount, quantity = null, unit_price = null]) => ({ kind, name, amount, quantity, unit_price })),
    total,
    ...changes,
  },
});

/** Two items, with a tip. */
export const DINNER = receipt(
  [
    ["item", "Pasta", "12,50"],
    ["item", "Wine", "18,00", "2", "9,00"],
    ["tip", "Service", "3,00"],
  ],
  "33,50",
);

/** A photo that no other test has, and what the fake OpenRouter answers when it's sent, once for each time. */
export async function photoOf(...replies: FakeReply[]) {
  for (;;) {
    const [width, height] = [randomInt(200, 900), randomInt(200, 900)];
    const url = `${OPENROUTER_URL}/photos/${width}x${height}`;
    const { status } = await fetch(url, { method: "PUT", body: JSON.stringify(replies) });
    if (status === 409) continue;
    if (status !== 200) throw new Error(`The fake OpenRouter answered ${status}.`);
    const png = Buffer.from(receiptImage(width, height));
    return {
      png,
      /** To choose in the browser. */
      file: { name: "receipt.png", mimeType: "image/png", buffer: png },
      requests: async () => (await (await fetch(url)).json()) as FakeRequest[],
    };
  }
}
