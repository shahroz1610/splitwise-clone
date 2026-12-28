import { mutation } from "@/lib/server/http";
import { savePayment } from "@/lib/server/payment";

export const POST = mutation(async (body, _ctx, viewer) => savePayment(null, body, viewer));
