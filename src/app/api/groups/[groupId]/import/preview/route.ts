import { mutation } from "@/lib/server/http";
import { previewImport } from "@/lib/server/splitwise";

/** Only looks at the file. It's a POST because the file is in the body. */
export const POST = mutation(async (body, _ctx, viewer) => previewImport(body, viewer));
