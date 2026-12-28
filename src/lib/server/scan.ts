import "server-only";
import { PAID_IN } from "../currency";
import { cleanImage, type ImageFile } from "../image-file";
import { oneLine } from "../text";
import type { Scan, ScanInOther } from "../types";
import type { Viewer } from "./auth";
import { check, HttpError } from "./http";
import { askAboutReceipt, type Failure } from "./openrouter";
import { imageFrom, loadPhoto } from "./photo";
import { otherCurrencies, readReceipt } from "./receipt";
import { db } from "./supabase";

/** How many photos can be read in a day, in UTC. Each costs money, and anyone can sign up. A second try counts too. */
const PER_ACCOUNT = 30;
const IN_TOTAL = 200;

/** What shows OpenRouter who pays, or null if there's none. Then the app doesn't mention reading receipts at all. */
export const scanKey = () => process.env.OPENROUTER_API_KEY?.trim() || null;

const MESSAGES: Record<Exclude<Failure["reason"], "limit">, [status: number, message: string]> = {
  setup: [502, "Reading receipts isn't set up right for this app, so whoever runs it has to look into it. Until then, enter the items yourself."],
  no_host: [503, "No service that reads receipts without keeping them is available at the moment. Try again later, or enter the items yourself."],
  busy: [503, "The service that reads receipts is busy. Try again in a minute."],
  timeout: [504, "Reading the receipt took too long. Try again, or enter the items yourself."],
  refused: [422, "The service that reads receipts couldn't use this photo. Try another one, or enter the items yourself."],
  too_long: [422, "This receipt is too long to read at once. Enter the items yourself."],
  invalid: [502, "The service that reads receipts gave an answer that can't be used. Try again, or enter the items yourself."],
  unavailable: [502, "The service that reads receipts can't be reached or has a problem. Try again in a minute."],
};

/**
 * Read a receipt: the photo in the request body, or one that an expense already has. Saves nothing. Only the photo is sent, without its metadata, so not
 * who's asking or for which group. ?currency= is what the form is in. If the receipt turns out to be in another one, nothing is assumed: the answer has it read
 * in each it can be, for someone to choose. Pages from before that was possible don't say, and only take the group's.
 */
export async function scanReceipt(body: Record<string, unknown>, req: Request, viewer: Viewer): Promise<Scan | ScanInOther> {
  const key = scanKey();
  if (!key) throw new HttpError(404, "Reading receipts isn't set up for this app.");
  const own = viewer.group.settings.currency;
  const asked = new URL(req.url).searchParams.get("currency");
  if (asked !== null && asked !== own && !PAID_IN.includes(asked)) throw new HttpError(400, "Choose another currency.");
  // Another site can't send that from a browser without asking first, so it can't use up anyone's scans.
  if (body.photo_id === undefined && !req.headers.get("content-type")?.startsWith("image/")) throw new HttpError(415, "Send a photo.");
  const image = body.photo_id === undefined ? await imageFrom(req) : await storedImage(body, viewer);
  let used: "account" | "total" | null = null;
  const reading = await askAboutReceipt(image, key, {
    // Saves money where it works. On Vercel it never fires with the Bun runtime, so there the answer is still paid for, and nobody gets it.
    cancelled: req.signal,
    claim: async () => {
      const claimed = check(await db().rpc("claim_scan", { p_user_id: viewer.user.id, p_per_account: PER_ACCOUNT, p_in_total: IN_TOTAL })) as "ok" | "account" | "total";
      if (claimed === "ok") return null;
      used = claimed;
      return { reason: "limit", detail: claimed };
    },
  }).catch((err) => {
    throw req.signal.aborted ? new HttpError(499, "Cancelled.") : err;
  });
  if ("failure" in reading) {
    const { reason, detail } = reading.failure;
    console.error(`reading a receipt failed: ${reason}, ${detail.replaceAll(key, "<key>")}`);
    if (reason === "limit") {
      const whose = used === "account" ? `You've scanned ${PER_ACCOUNT} receipts today, which is the most there can be.` : "No more receipts can be scanned in this app today.";
      throw new HttpError(429, `${whose} Enter the items yourself, or try again tomorrow.`);
    }
    throw new HttpError(...MESSAGES[reason]);
  }
  const read = (currency: string) => readReceipt(reading.answer, currency, new Date(), currency !== own);
  const others = asked === null ? [] : otherCurrencies(reading.answer, asked).map((currency) => ({ currency, result: read(currency) }));
  const choices = others.flatMap(({ currency, result }) => (result.ok ? [{ currency, scan: result.scan }] : []));
  if (choices.length) return { printed: oneLine(reading.answer.currency!).slice(0, 20), choices };
  // What's wrong with it otherwise has nothing to do with the currency.
  const result = others[0]?.result ?? read(asked ?? own);
  if (!result.ok) throw new HttpError(422, result.error);
  return result.scan;
}

async function storedImage({ expense_id, photo_id }: Record<string, unknown>, viewer: Viewer): Promise<ImageFile> {
  const { data } = await loadPhoto(String(expense_id), String(photo_id), viewer);
  const image = cleanImage(new Uint8Array(await data.arrayBuffer()));
  if (!image) throw new HttpError(415, "This photo can't be read.");
  return image;
}
