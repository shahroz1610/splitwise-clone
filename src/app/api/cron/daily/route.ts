import { connection } from "next/server";
import { errorResponse, HttpError, json } from "@/lib/server/http";
import { createAllDueExpenses } from "@/lib/server/schedule";
import { cronSecretMatches } from "@/lib/server/secrets";

/** Well below what Vercel allows. What's left is done the next day, or when someone opens the group. */
const TIME_LIMIT = 45_000;

/**
 * Called once a day by Vercel, see vercel.json. Creates the repeating expenses of groups that nobody opens: for everyone else that
 * happens when they load the group.
 */
export async function GET(req: Request) {
  // Outside the try so the prerender bail-out isn't swallowed.
  await connection();
  try {
    if (!cronSecretMatches(req.headers.get("authorization"), process.env.CRON_SECRET)) throw new HttpError(401, "Not allowed.");
    const result = await createAllDueExpenses(Date.now() + TIME_LIMIT);
    return json(result, result.failed ? 500 : 200);
  } catch (err) {
    return errorResponse(err);
  }
}
