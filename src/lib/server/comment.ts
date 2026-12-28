import "server-only";
import type { Comment } from "../types";
import type { Viewer } from "./auth";
import { requireExpense } from "./expense";
import { check, HttpError, str } from "./http";
import { expenseTouched } from "./notify";
import { allGroupRows, compare, isUuid } from "./rows";
import { db } from "./supabase";

/** Everything said about an expense, oldest first. */
export async function loadComments(expenseId: string, viewer: Viewer): Promise<Comment[]> {
  await requireExpense(expenseId, viewer);
  const rows = await allGroupRows<Comment>("comments", "id, member_id, body, created_at", viewer.group.id, expenseId);
  return rows.sort((a, b) => compare(a.created_at, b.created_at) || compare(a.id, b.id));
}

export async function addComment(expenseId: string, body: Record<string, unknown>, viewer: Viewer) {
  const { group, member } = viewer;
  const text = str(body.body, "Comment", { max: 1000, lines: true });
  const id = isUuid(expenseId)
    ? (check(await db().rpc("add_comment", { p_group_id: group.id, p_expense_id: expenseId, p_member_id: member.id, p_body: text, p_actor_name: member.name })) as string | null)
    : null;
  if (!id) throw new HttpError(404, "Expense not found.");
  expenseTouched(viewer, expenseId, "commented on");
  return { id };
}

/** For good. Only its author can. */
export async function deleteComment(expenseId: string, id: string, viewer: Viewer) {
  await requireExpense(expenseId, viewer);
  if (!isUuid(id)) throw new HttpError(404, "Comment not found.");
  const which = { group_id: viewer.group.id, expense_id: expenseId, id };
  const comment = check(await db().from("comments").select("member_id").match(which).maybeSingle()) as Pick<Comment, "member_id"> | null;
  if (!comment) throw new HttpError(404, "Comment not found.");
  if (comment.member_id !== viewer.member.id) throw new HttpError(403, "You can only delete your own comments.");
  check(await db().from("comments").delete().match(which));
}
