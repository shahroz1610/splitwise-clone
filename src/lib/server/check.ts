import "server-only";
import { HttpError } from "./errors";

export function check<T>(result: { data: T; error: { message: string; code?: string; details?: string | null } | null }): T {
  // Someone deleted a person after this request made sure they were there.
  if (result.error?.code === "23503" && result.error.details?.includes('is not present in table "members"'))
    throw new HttpError(400, "One of the selected people no longer exists.");
  if (result.error) throw new HttpError(500, result.error.message);
  return result.data;
}
