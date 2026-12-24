import { loadDeleted } from "@/lib/server/deleted";
import { query } from "@/lib/server/http";

/** Deleted expenses and payments, however long ago. The group itself only comes with its latest activity. */
export const GET = query((viewer, _ctx, req) => loadDeleted(new URL(req.url).searchParams.get("before"), viewer));
