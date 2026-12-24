import "server-only";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { cleanImage } from "../image-file";
import { MAX_PHOTO_BYTES, MAX_PHOTOS } from "../photos";
import type { Viewer } from "./auth";
import { requireExpense } from "./expense";
import { check, HttpError, readBytes } from "./http";
import { isUuid } from "./rows";
import { db } from "./supabase";

// A photo is a file in Storage and a row that says which expense it belongs to. The file is stored before the row and deleted after it,
// so whatever fails in between, there's never a photo without its file. What can be left over is a file that nothing refers to.

const files = () => db().storage.from("receipts");

/** Where the file of a photo is. The browser never gets to see this. */
const filePath = (groupId: string, expenseId: string, id: string) => `${groupId}/${expenseId}/${id}`;

/** Add the photo in the request body to an expense. */
export async function addPhoto(expenseId: string, req: Request, viewer: Viewer) {
  const { group, member } = viewer;
  await requireExpense(expenseId, viewer);
  const image = cleanImage(await readBytes(req, MAX_PHOTO_BYTES, "This photo is too big."));
  if (!image) throw new HttpError(415, "Only JPEG, PNG and WebP photos can be added.");

  const id = randomUUID();
  const path = filePath(group.id, expenseId, id);
  const stored = await files().upload(path, image.bytes, { contentType: image.type });
  if (stored.error) {
    console.error("storing a photo failed", stored.error);
    throw new HttpError(502, "The photo couldn't be stored. Try again.");
  }
  after(deleteUnusedFiles);
  // If this fails without an answer, the row may still be there. So the file stays, and is cleaned up later if it isn't.
  const added = check(await db().rpc("add_receipt_photo", { p_group_id: group.id, p_expense_id: expenseId, p_id: id, p_content_type: image.type, p_actor_name: member.name })) as
    | "added"
    | "full"
    | null;
  if (added !== "added") {
    await deleteFiles([path]);
    throw added ? new HttpError(409, `An expense can have up to ${MAX_PHOTOS} photos. Remove one first.`) : new HttpError(404, "Expense not found.");
  }
  return { id };
}

/** The picture itself. */
export async function readPhoto(expenseId: string, id: string, { group }: Viewer): Promise<Response> {
  const photo =
    isUuid(expenseId) && isUuid(id)
      ? (check(
          await db()
            .from("receipt_photos")
            .select("content_type, expenses!inner(id)")
            .match({ group_id: group.id, expense_id: expenseId, id })
            .is("expenses.deleted_at", null)
            .maybeSingle(),
        ) as { content_type: string } | null)
      : null;
  if (!photo) throw new HttpError(404, "Photo not found.");
  const { data, error } = await files().download(filePath(group.id, expenseId, id));
  if (error) {
    console.error("reading a photo failed", error);
    throw new HttpError(502, "The photo couldn't be loaded. Try again.");
  }
  return new Response(data, {
    headers: {
      "Content-Type": photo.content_type,
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      // Never on disk: it would still be there after signing out.
      "Cache-Control": "private, no-store",
    },
  });
}

export async function removePhoto(expenseId: string, id: string, { group, member }: Viewer) {
  const removed =
    isUuid(expenseId) &&
    isUuid(id) &&
    (check(await db().rpc("remove_receipt_photo", { p_group_id: group.id, p_expense_id: expenseId, p_id: id, p_actor_name: member.name })) as boolean);
  if (!removed) throw new HttpError(404, "Photo not found.");
  after(deleteUnusedFiles);
  await deleteFiles([filePath(group.id, expenseId, id)]);
}

/** If it doesn't work, the files are only in the way, and get another chance later. */
async function deleteFiles(paths: string[]) {
  const { error } = await files().remove(paths);
  if (error) console.error("deleting photo files failed", error);
}

/** Clean up after earlier requests, of any group, that failed halfway. */
async function deleteUnusedFiles() {
  const { data, error } = await db().rpc("unused_receipt_files");
  if (error) console.error("looking for unused photo files failed", error);
  else if (data.length) await deleteFiles(data);
}
