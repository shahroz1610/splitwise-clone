import { pickRoute, savePicks } from "@/lib/server/picks";

/** Save what someone had. The only thing in the app that can be changed without an account. */
export const PUT = pickRoute(savePicks);
