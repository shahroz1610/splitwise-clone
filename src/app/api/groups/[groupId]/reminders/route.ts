import { mutation } from "@/lib/server/http";
import { remind } from "@/lib/server/reminder";

export const POST = mutation(async (body, _ctx, viewer) => remind(body.member_id, viewer));
