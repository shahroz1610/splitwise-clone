import { connection } from "next/server";
import { liveAccess } from "@/lib/server/auth";
import { errorResponse, json, requireUser } from "@/lib/server/http";

/** What a browser needs to hear about changes, see src/lib/live.ts. Which groups it may listen to is up to the database. */
export async function GET() {
  // Outside the try so the prerender bail-out isn't swallowed.
  await connection();
  try {
    return json(await liveAccess(await requireUser()));
  } catch (err) {
    return errorResponse(err);
  }
}
