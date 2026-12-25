import { connection } from "next/server";
import { errorResponse, json, readBody, requireUser } from "@/lib/server/http";
import { ownUpiId, saveUpiId } from "@/lib/server/upi";

/** My own UPI ID. It belongs to the account, so it's the same in all groups. With the account's email address, so that a page can tell whether it's the one it shows. */
export async function GET() {
  // Outside the try so the prerender bail-out isn't swallowed.
  await connection();
  try {
    const user = await requireUser();
    return json({ upi_id: await ownUpiId(user), email: user.email });
  } catch (err) {
    return errorResponse(err);
  }
}

/** Set it, or remove it with null. */
export async function PUT(req: Request) {
  try {
    const user = await requireUser();
    await saveUpiId(await readBody(req), user);
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
