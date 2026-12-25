import "server-only";
import type { PayeeUpi } from "../types";
import { MAX_UPI_ID, upiIdError } from "../upi";
import { type AuthUser, isLiveSession, type Viewer } from "./auth";
import { check, HttpError, str } from "./http";
import { db } from "./supabase";

/** An account's own UPI ID, or null. */
export async function ownUpiId(user: AuthUser): Promise<string | null> {
  return check(await db().from("upi_ids").select("upi_id").eq("user_id", user.id).maybeSingle())?.upi_id ?? null;
}

/** Set or, with null, remove it. Only ever for the account that's signed in, and not with a copy of its token after it signed out: this decides who gets money. */
export async function saveUpiId(value: unknown, user: AuthUser) {
  if (!(await isLiveSession(user))) throw new HttpError(401, "Sign in to continue.");
  if (value === null) {
    check(await db().from("upi_ids").delete().eq("user_id", user.id));
    return;
  }
  const id = str(value, "Your UPI ID", { max: MAX_UPI_ID });
  const wrong = upiIdError(id);
  if (wrong) throw new HttpError(400, wrong);
  check(await db().rpc("save_upi_id", { p_user_id: user.id, p_upi_id: id }));
}

/** Where someone in the viewer's group gets paid. The answer is the same for everyone who can't be paid here, whatever the reason. */
export async function payeeUpi(memberId: string, { group }: Viewer): Promise<PayeeUpi> {
  if (!group.members.has(memberId)) throw new HttpError(404, "Person not found.");
  return (check(await db().rpc("member_upi_id", { p_group_id: group.id, p_member_id: memberId })) as PayeeUpi | null) ?? { upi_id: null, recent: false };
}
