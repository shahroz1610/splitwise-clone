import "server-only";
import { HttpError } from "./http";

/** Which version of what's being changed whoever did that saw: its `updated_at`. Null if a request doesn't say, as from a page of an earlier app version. */
export function readSeen({ seen }: Record<string, unknown>): string | null {
  if (seen == null) return null;
  if (typeof seen !== "string" || !/^[0-9T:.+-]{19,40}$/.test(seen)) throw new HttpError(400, "Reload the page, then try again.");
  return seen;
}

/** For a change that was made without seeing the latest version, which nobody's change may be lost to. `what` is how it is now, and `seen` lets them go on. */
export const changedSince = (what: string, seen: unknown, next = "Save again to replace that with what's here, or close this to keep it.") =>
  new HttpError(409, `This was changed after you opened it. Now it's ${what}. ${next}`, {
    code: "changed_since",
    seen,
  });

/** What require_seen in the database refused a change with: how it is now, or null if it was something else. */
export const unseen = <T>(error: { code: string; details: string } | null) => (error?.code === "SEEN1" ? (JSON.parse(error.details) as T & { updated_at: string }) : null);
