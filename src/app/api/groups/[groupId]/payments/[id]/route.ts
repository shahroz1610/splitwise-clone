import { deletePayment } from "@/lib/server/deleted";
import { mutation } from "@/lib/server/http";
import { savePayment } from "@/lib/server/payment";

type Ctx = RouteContext<"/api/groups/[groupId]/payments/[id]">;

export const PATCH = mutation<Ctx>(async (body, ctx, viewer) => savePayment((await ctx.params).id, body, viewer));

export const DELETE = mutation<Ctx>(async (_body, ctx, viewer) => {
  await deletePayment((await ctx.params).id, viewer);
});
