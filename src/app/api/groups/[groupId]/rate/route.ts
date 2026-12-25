import { PAID_IN } from "@/lib/currency";
import { date, HttpError, query } from "@/lib/server/http";
import { findRate, NoRate } from "@/lib/server/rates";

/** What one of a currency was in the group's, to offer it in the form of an expense: ?currency=THB&date=2026-12-24. */
export const GET = query(async ({ group }, _ctx, req) => {
  const { searchParams } = new URL(req.url);
  const from = searchParams.get("currency") ?? "";
  const to = group.settings.currency;
  if (!PAID_IN.includes(from) || from === to) throw new HttpError(400, "Choose another currency than the group's.");
  try {
    return await findRate(from, to, date(searchParams.get("date"), "Date"));
  } catch (err) {
    throw err instanceof NoRate ? new HttpError(err.status, err.message) : err;
  }
});
