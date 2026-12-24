import { errorResponse, json } from "@/lib/server/http";
import { openPickLink, readPickRequest } from "@/lib/server/picks";

/** What a link for picking shows. Without an account: whoever has the token may see it. A POST, so that the token isn't in the address, which gets logged. */
export async function POST(req: Request) {
  try {
    return json(await openPickLink((await readPickRequest(req)).token));
  } catch (err) {
    return errorResponse(err);
  }
}
