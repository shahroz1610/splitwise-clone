import { deleteComment } from "@/lib/server/comment";
import { mutation } from "@/lib/server/http";

type Ctx = RouteContext<"/api/groups/[groupId]/expenses/[id]/comments/[commentId]">;

export const DELETE = mutation<Ctx>(async (_body, ctx, viewer) => {
  const { id, commentId } = await ctx.params;
  await deleteComment(id, commentId, viewer);
});
