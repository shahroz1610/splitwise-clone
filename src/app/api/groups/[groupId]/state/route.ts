import { query } from "@/lib/server/http";
import { timed } from "@/lib/server/http-timing";
import { loadState } from "@/lib/server/state";

export const GET = query((viewer) => timed("state load", loadState(viewer)));
