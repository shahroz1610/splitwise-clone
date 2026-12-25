import { mutation } from "@/lib/server/http";
import { scanReceipt } from "@/lib/server/scan";

/** In seconds. Vercel stops it then, so it has to be more than what reading a receipt may take, see src/lib/server/openrouter.ts. */
export const maxDuration = 60;

/** Read a receipt into items, without saving anything. The body is the image file, or JSON with the ids of an expense and one of its photos. */
export const POST = mutation(async (body, _ctx, viewer, req) => scanReceipt(body, req, viewer));
