import { deleteExpense } from "@/lib/server/deleted";
import { saveExpense } from "@/lib/server/expense";
import { mutation } from "@/lib/server/http";

type Ctx = RouteContext<"/api/groups/[groupId]/expenses/[id]">;

export const PUT = mutation<Ctx>(async (body, ctx, viewer) => saveExpense((await ctx.params).id, body, viewer));

export const DELETE = mutation<Ctx>(async (_body, ctx, viewer) => {
  await deleteExpense((await ctx.params).id, viewer);
});
