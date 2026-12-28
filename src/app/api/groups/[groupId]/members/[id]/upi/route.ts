import { query } from "@/lib/server/http";
import { payeeUpi } from "@/lib/server/upi";

type Ctx = RouteContext<"/api/groups/[groupId]/members/[id]/upi">;

/** For paying someone. It's not in the group's state, so that it's only sent when it's needed. */
export const GET = query<Ctx>(async (viewer, ctx) => payeeUpi((await ctx.params).id, viewer));
