import { mutation } from "@/lib/server/http";
import { importFile } from "@/lib/server/splitwise";

/** Import a file from Splitwise: everything in it that's new. */
export const POST = mutation(async (body, _ctx, viewer) => importFile(body, viewer));
