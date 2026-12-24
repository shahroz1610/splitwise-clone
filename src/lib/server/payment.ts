import "server-only";
import { formatMoney } from "../money";
import type { Viewer } from "./auth";
import { cents, check, date, HttpError, logActivity, str } from "./http";
import { paymentTouched, peopleOnPayment } from "./notify";
import { isUuid } from "./rows";
import { db } from "./supabase";

/** Validate a payment, then record it (`id` is null) or replace an existing one, and log the activity. */
export async function savePayment(id: string | null, body: Record<string, unknown>, viewer: Viewer) {
  const { group, member } = viewer;
  if (id !== null && !isUuid(id)) throw new HttpError(404, "Payment not found.");
  const from = str(body.from_member, "Payer");
  const to = str(body.to_member, "Recipient");
  if (from === to) throw new HttpError(400, "Payer and recipient must be different people.");
  const amount = cents(body.amount_cents, "Amount");
  const paymentDate = date(body.payment_date, "Date");
  const note = str(body.note, "Note", { max: 300, optional: true }) || null;

  const { members, settings } = group;
  if (!members.has(from) || !members.has(to)) throw new HttpError(400, "One of the selected people no longer exists.");

  const values = { from_member: from, to_member: to, amount_cents: amount, payment_date: paymentDate, note };
  const before = id ? await peopleOnPayment(group.id, id) : [];
  const payments = db().from("payments");
  const saving = id ? payments.update(values).eq("group_id", group.id).eq("id", id).is("deleted_at", null) : payments.insert({ ...values, group_id: group.id });
  const row = check(await saving.select("id").maybeSingle()) as { id: string } | null;
  if (!row) throw new HttpError(404, "Payment not found.");

  const [payer, recipient, money] = [members.get(from)!.name, members.get(to)!.name, formatMoney(amount, settings.currency)];
  await logActivity(group.id, member.name, {
    kind: id ? "payment_updated" : "payment_added",
    message: id ? `Updated payment: ${payer} → ${recipient} ${money}` : `${payer} paid ${recipient} ${money}`,
    amount_cents: amount,
    payment_id: row.id,
  });
  paymentTouched(viewer, row.id, values, id ? "changed" : "recorded", before);
  return row;
}
