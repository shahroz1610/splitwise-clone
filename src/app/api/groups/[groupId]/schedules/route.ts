import { mutation } from "@/lib/server/http";
import { saveSchedule } from "@/lib/server/schedule";

export const POST = mutation(async (body, _ctx, viewer) => saveSchedule(null, body, viewer));
