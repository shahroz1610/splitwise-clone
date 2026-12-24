import { mutation } from "@/lib/server/http";
import { addPhoto } from "@/lib/server/photo";

type Ctx = RouteContext<"/api/groups/[groupId]/expenses/[id]/photos">;

/** The body is the image file. */
export const POST = mutation<Ctx>(async (_body, ctx, viewer, req) => addPhoto((await ctx.params).id, req, viewer));
