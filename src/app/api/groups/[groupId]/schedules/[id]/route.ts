import { mutation } from "@/lib/server/http";
import { saveSchedule, stopSchedule } from "@/lib/server/schedule";

type Ctx = RouteContext<"/api/groups/[groupId]/schedules/[id]">;

/** Only changes the ones still to come. */
export const PUT = mutation<Ctx>(async (body, ctx, viewer) => saveSchedule((await ctx.params).id, body, viewer));

/** No more from now on. The expenses there are stay. */
export const DELETE = mutation<Ctx>(async (body, ctx, viewer) => {
  await stopSchedule((await ctx.params).id, body.give_up === true, viewer);
});
