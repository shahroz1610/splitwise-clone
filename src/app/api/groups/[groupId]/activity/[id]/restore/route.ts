import { restoreFrom } from "@/lib/server/deleted";
import { mutation } from "@/lib/server/http";

type Ctx = RouteContext<"/api/groups/[groupId]/activity/[id]/restore">;

/** Undo the deletion an activity entry is about. */
export const POST = mutation<Ctx>(async (_body, ctx, viewer) => restoreFrom((await ctx.params).id, viewer));
