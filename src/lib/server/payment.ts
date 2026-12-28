import "server-only";
import { formatMoney } from "../money";
import type { Payment, PaymentPart } from "../types";
import type { Viewer } from "./auth";
import { cents, check, date, HttpError, str } from "./http";
import { paymentTouched, peopleOnPayment } from "./notify";
import { isUuid } from "./rows";
import { changedSince, howItIs, readSeen, unseen } from "./seen";
import { db } from "./supabase";

/** More than anyone ticks, and few enough to always be loaded with the payment. */
const MAX_PARTS = 500;
/** What save_payment fails with if a part is more than what's open. */
const NO_ROOM = "PAR01";

/** What a payment is for, from a request body. Null if that doesn't say, as from a page that was opened before there was such a thing. */
function readParts(parts: unknown, amount: number): PaymentPart[] | null {
  if (parts === undefined) return null;
  if (!Array.isArray(parts) || parts.length > MAX_PARTS) throw new HttpError(400, `Choose up to ${MAX_PARTS} expenses.`);
  const read = parts.map((p: { expense_id?: unknown; amount_cents?: unknown } | null) => {
    if (!isUuid(p?.expense_id)) throw new HttpError(400, "One of the expenses no longer exists.");
    return { expense_id: p.expense_id, amount_cents: cents(p.amount_cents, "What's for each expense") };
  });
  if (new Set(read.map((p) => p.expense_id)).size !== read.length) throw new HttpError(400, "An expense appears twice.");
  if (read.reduce((sum, p) => sum + p.amount_cents, 0) > amount) throw new HttpError(400, "The expenses come to more than the payment.");
  return read;
}

/** Validate a payment, then record it (`id` is null) or replace an existing one, with what it's for and its activity entry. */
export async function savePayment(id: string | null, body: Record<string, unknown>, viewer: Viewer) {
  const { group, member } = viewer;
  if (id !== null && !isUuid(id)) throw new HttpError(404, "Payment not found.");
  const from = str(body.from_member, "Payer");
  const to = str(body.to_member, "Recipient");
  if (from === to) throw new HttpError(400, "Payer and recipient must be different people.");
  const amount = cents(body.amount_cents, "Amount");
  const paymentDate = date(body.payment_date, "Date");
  const note = str(body.note, "Note", { max: 300, optional: true }) || null;

  const parts = readParts(body.parts, amount);

  const { members, settings } = group;
  if (!members.has(from) || !members.has(to)) throw new HttpError(400, "One of the selected people no longer exists.");

  const before = id ? await peopleOnPayment(group.id, id) : [];
  const [payer, recipient, money] = [members.get(from)!.name, members.get(to)!.name, formatMoney(amount, settings.currency)];
  const result = await db().rpc("save_payment", {
    p_group_id: group.id,
    p_id: id,
    p_from_member: from,
    p_to_member: to,
    p_amount_cents: amount,
    p_payment_date: paymentDate,
    p_note: note,
    p_parts: parts,
    p_actor_name: member.name,
    // The database adds what it's for.
    p_activity_message: id ? `Updated payment: ${payer} → ${recipient} ${money}` : `${payer} paid ${recipient} ${money}`,
    p_seen: id && readSeen(body),
  });
  const now = unseen<Pick<Payment, "from_member" | "to_member" | "amount_cents">>(result.error);
  if (now) {
    const name = (id: string) => members.get(id)?.name ?? "someone";
    const what = `${name(now.from_member)} → ${name(now.to_member)} ${formatMoney(now.amount_cents, settings.currency)}`;
    throw changedSince(howItIs(what, `${payer} → ${recipient} ${money}`, "the date, the note or the expenses it's for"), now.updated_at);
  }
  if (result.error?.code === NO_ROOM)
    throw new HttpError(409, "What's open on these expenses has changed in the meantime. Look at what the payment is for now, and save again.", { code: "parts_changed" });
  if (result.error?.code === "23503" && result.error.details?.includes('is not present in table "expenses"')) throw new HttpError(400, "One of the expenses no longer exists.");
  const saved = check(result) as string | null;
  if (!saved) throw new HttpError(404, "Payment not found.");
  paymentTouched(viewer, saved, { from_member: from, to_member: to, amount_cents: amount }, id ? "changed" : "recorded", before);
  return { id: saved };
}
