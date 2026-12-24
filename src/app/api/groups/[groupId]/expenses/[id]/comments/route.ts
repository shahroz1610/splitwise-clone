import { addComment, loadComments } from "@/lib/server/comment";
import { mutation, query } from "@/lib/server/http";

type Ctx = RouteContext<"/api/groups/[groupId]/expenses/[id]/comments">;

export const GET = query<Ctx>(async (viewer, ctx) => loadComments((await ctx.params).id, viewer));

export const POST = mutation<Ctx>(async (body, ctx, viewer) => addComment((await ctx.params).id, body, viewer));
