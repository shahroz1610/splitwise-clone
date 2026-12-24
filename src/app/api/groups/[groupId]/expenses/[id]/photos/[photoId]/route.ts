import { mutation, query } from "@/lib/server/http";
import { addPhoto, readPhoto, removePhoto } from "@/lib/server/photo";

type Ctx = RouteContext<"/api/groups/[groupId]/expenses/[id]/photos/[photoId]">;

export const GET = query<Ctx>(async (viewer, ctx) => {
  const { id, photoId } = await ctx.params;
  return readPhoto(id, photoId, viewer);
});

/** The body is the image file. The sender chooses the id, so that it can try again without adding the photo twice. */
export const PUT = mutation<Ctx>(async (_body, ctx, viewer, req) => {
  const { id, photoId } = await ctx.params;
  return addPhoto(id, photoId, req, viewer);
});

export const DELETE = mutation<Ctx>(async (_body, ctx, viewer) => {
  const { id, photoId } = await ctx.params;
  await removePhoto(id, photoId, viewer);
});
