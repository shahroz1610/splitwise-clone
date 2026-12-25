import { openPickLink, pickRoute } from "@/lib/server/picks";

/** What a link for picking shows. Without an account: whoever has the token may see it. A POST, so that the token isn't in the address, which gets logged. */
export const POST = pickRoute(openPickLink);
