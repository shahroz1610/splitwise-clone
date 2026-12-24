import { mutation, query } from "@/lib/server/http";
import { loadPickLink, makePickLink, removePickLink } from "@/lib/server/picks";

type Ctx = RouteContext<"/api/groups/[groupId]/expenses/[id]/link">;

/** The link for picking who had what, and the picks so far. */
export const GET = query<Ctx>(async (viewer, ctx) => loadPickLink((await ctx.params).id, viewer));

export const POST = mutation<Ctx>(async (body, ctx, viewer) => makePickLink((await ctx.params).id, body.replace === true, viewer));

export const DELETE = mutation<Ctx>(async (_body, ctx, viewer) => {
  await removePickLink((await ctx.params).id, viewer);
});
