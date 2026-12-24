import "server-only";
import { CATEGORY_COLORS, isCategoryIcon } from "../categories";
import type { Category } from "../types";
import { HttpError, str } from "./http";

/** Check before an id reaches Postgres. Whether the group has a category with it is another matter. */
export function isCategoryId(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]{1,40}$/.test(value);
}

/** Validate the parts of a category that are in the request; the rest are left out. */
export function categoryChanges(body: Record<string, unknown>): Partial<Omit<Category, "id">> {
  const changes: Partial<Omit<Category, "id">> = {};
  if (body.label !== undefined) changes.label = str(body.label, "Name", { max: 40 });
  if (body.icon !== undefined) {
    if (!isCategoryIcon(body.icon)) throw new HttpError(400, "Choose one of the icons.");
    changes.icon = body.icon;
  }
  if (body.color !== undefined) {
    if (typeof body.color !== "string" || !Object.hasOwn(CATEGORY_COLORS, body.color)) throw new HttpError(400, "Choose one of the colours.");
    changes.color = body.color;
  }
  return changes;
}

/** The unique index on labels ignores case, and settles two people adding the same one at once. */
export function checkLabelIsFree(error: { code: string } | null, label: string | undefined) {
  if (error?.code === "23505") throw new HttpError(409, `There's already a category called “${label}”.`);
}
