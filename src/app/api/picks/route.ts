import { errorResponse, json } from "@/lib/server/http";
import { readPickRequest, savePicks } from "@/lib/server/picks";

/** Save what someone had. The only thing in the app that can be changed without an account. */
export async function PUT(req: Request) {
  try {
    return json(await savePicks(await readPickRequest(req)));
  } catch (err) {
    return errorResponse(err);
  }
}
