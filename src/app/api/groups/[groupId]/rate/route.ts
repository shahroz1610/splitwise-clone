import { PAID_IN } from "@/lib/currency";
import { check, date, HttpError, query } from "@/lib/server/http";
import { findRate, NoRate, RATE_LIMITS } from "@/lib/server/rates";
import { db } from "@/lib/server/supabase";

/** What one of a currency was in the group's, to offer it in the form of an expense: ?currency=THB&date=2026-12-24. */
export const GET = query(async ({ group, user }, _ctx, req) => {
  const { searchParams } = new URL(req.url);
  const from = searchParams.get("currency") ?? "";
  const to = group.settings.currency;
  if (!PAID_IN.includes(from) || from === to) throw new HttpError(400, "Choose another currency than the group's.");
  const claim = async () => check(await db().rpc("claim_rate", { p_user_id: user.id, p_per_account: RATE_LIMITS.account, p_in_total: RATE_LIMITS.total }));
  try {
    return await findRate(from, to, date(searchParams.get("date"), "Date"), claim);
  } catch (err) {
    throw err instanceof NoRate ? new HttpError(err.status, err.message) : err;
  }
});
