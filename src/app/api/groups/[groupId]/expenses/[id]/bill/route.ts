import { loadBill } from "@/lib/server/expense";
import { query } from "@/lib/server/http";

type Ctx = RouteContext<"/api/groups/[groupId]/expenses/[id]/bill">;

export const GET = query<Ctx>(async (viewer, ctx) => loadBill((await ctx.params).id, viewer));
