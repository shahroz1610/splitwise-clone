import "server-only";
import type { PayeeUpi } from "../types";
import { MAX_UPI_ID, upiIdError } from "../upi";
import type { AuthUser, Viewer } from "./auth";
import { check, HttpError, str } from "./http";
import { isUuid } from "./rows";
import { db } from "./supabase";

/** An account's own UPI ID, or null. */
export async function ownUpiId(user: AuthUser): Promise<string | null> {
  return check(await db().from("upi_ids").select("upi_id").eq("user_id", user.id).maybeSingle())?.upi_id ?? null;
}

/**
 * Set or, with null, remove it. Only ever for the account that's signed in, and only if that's the one the page was showing, by its email address: someone else may
 * have signed in in another tab. Setting it takes a sign-in that hasn't ended, not just a copy of its token, because this decides who gets money.
 */
export async function saveUpiId({ upi_id, email }: Record<string, unknown>, user: AuthUser) {
  if (email !== user.email) {
    throw new HttpError(409, "Another account is signed in here now, so nothing was changed. Load the page again.", { code: "account_changed" });
  }
  const id = upi_id === null ? null : str(upi_id, "Your UPI ID", { max: MAX_UPI_ID });
  const wrong = id !== null && upiIdError(id);
  if (wrong) throw new HttpError(400, wrong);
  const session = isUuid(user.session_id) ? user.session_id : null;
  const saved = check(await db().rpc("save_upi_id", { p_user_id: user.id, p_session_id: session, p_upi_id: id }));
  if (!saved) throw new HttpError(403, "Your UPI ID wasn't saved, because the app can't confirm that this sign-in is still valid. Signing out and in again may help.");
}

/** Where someone in the viewer's group gets paid. The answer is the same for everyone who can't be paid here, whatever the reason. */
export async function payeeUpi(memberId: string, { group }: Viewer): Promise<PayeeUpi> {
  if (!group.members.has(memberId)) throw new HttpError(404, "Person not found.");
  return (check(await db().rpc("member_upi_id", { p_group_id: group.id, p_member_id: memberId })) as PayeeUpi | null) ?? { upi_id: null, recent: false, claimed: false };
}
