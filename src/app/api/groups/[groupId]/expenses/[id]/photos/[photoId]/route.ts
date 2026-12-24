import { mutation, query } from "@/lib/server/http";
import { readPhoto, removePhoto } from "@/lib/server/photo";

type Ctx = RouteContext<"/api/groups/[groupId]/expenses/[id]/photos/[photoId]">;

export const GET = query<Ctx>(async (viewer, ctx) => {
  const { id, photoId } = await ctx.params;
  return readPhoto(id, photoId, viewer);
});

export const DELETE = mutation<Ctx>(async (_body, ctx, viewer) => {
  const { id, photoId } = await ctx.params;
  await removePhoto(id, photoId, viewer);
});
