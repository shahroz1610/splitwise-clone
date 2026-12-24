import "server-only";
import { connection } from "next/server";
import { isDate } from "../dates";
import { MAX_CENTS } from "../money";
import { isVisible, oneLine, severalLines } from "../text";
import { type AuthUser, getUser, getViewer, type Viewer } from "./auth";
import { check } from "./check";
import { HttpError } from "./errors";
import { timed } from "./http-timing";
import { db } from "./supabase";

export function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/** Turn anything a handler threw into a JSON error response. */
export function errorResponse(err: unknown) {
  if (err instanceof HttpError) return json({ ...err.details, error: err.message }, err.status);
  console.error(err);
  return json({ error: err instanceof Error ? err.message : "Something went wrong." }, 500);
}

export async function requireUser(): Promise<AuthUser> {
  const user = await getUser();
  if (!user) throw new HttpError(401, "Sign in to continue.");
  return user;
}

/** Signed-in user who is an active member of this group. Everyone else gets the same 404 as for a group that doesn't exist. */
export async function requireMember(groupId: string): Promise<Viewer> {
  const viewer = await getViewer(await requireUser(), groupId);
  if (!viewer) throw new HttpError(404, "Group not found.");
  return viewer;
}

/** Whether a request says it's JSON. Other sites can't send that from a browser without asking first, unlike "text/plain; x=application/json". */
export const isJson = (req: Request) => req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json";

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  if (!isJson(req)) return {};
  const body: unknown = await req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** Read a body that isn't JSON. Stops as soon as it's more than `max` bytes. */
export async function readBytes(req: Request, max: number, tooBig: string): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // It was JSON after all.
  if (req.bodyUsed) return new Uint8Array();
  if (Number(req.headers.get("content-length")) > max) throw new HttpError(413, tooBig);
  for await (const chunk of (req.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, tooBig);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

type GroupCtx = { params: Promise<{ groupId: string }> };

/** Wrap a route handler that reads group data: require an active member of the group in the URL. Sends JSON, unless it returns a Response. */
export function query<Ctx extends GroupCtx>(handler: (viewer: Viewer, ctx: Ctx, req: Request) => Promise<unknown>) {
  return async (req: Request, ctx: Ctx) => {
    // Always run at request time; never prerender group data at build.
    // Must stay outside the try so the prerender bail-out isn't swallowed.
    await connection();
    try {
      const result = await handler(await requireMember((await ctx.params).groupId), ctx, req);
      return result instanceof Response ? result : json(result);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

/**
 * Wrap a mutating route handler: require an active member of the group in the URL, parse JSON, and map
 * errors to responses. A body that isn't JSON is left for the handler to read from the request. Handlers must take the group and the actor from `viewer`, never from the body.
 */
export function mutation<Ctx extends GroupCtx>(handler: (body: Record<string, unknown>, ctx: Ctx, viewer: Viewer, req: Request) => Promise<unknown>) {
  return async (req: Request, ctx: Ctx) => {
    try {
      const started = performance.now();
      const viewer = await timed("auth+member", requireMember((await ctx.params).groupId));
      const body = await readBody(req);
      const result = await timed("handler", handler(body, ctx, viewer, req));
      console.log(`[timing] ${req.method} ${new URL(req.url).pathname} total ${(performance.now() - started).toFixed(0)}ms`);
      return json(result ?? { ok: true });
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export async function logActivity(groupId: string, actorName: string, entry: { kind: string; message: string; amount_cents?: number; payment_id?: string }) {
  const { error } = await timed(
    "activity insert",
    db()
      .from("activity")
      .insert({ ...entry, group_id: groupId, actor_name: actorName }),
  );
  if (error) console.error("activity log failed", error);
}

/** Text from a request body, cleaned up. It's put in one line unless it can have several. */
export function str(v: unknown, field: string, { max = 200, optional = false, lines = false } = {}): string {
  if (v == null || v === "") {
    if (optional) return "";
    throw new HttpError(400, `${field} is required.`);
  }
  if (typeof v !== "string") throw new HttpError(400, `${field} must be text.`);
  const s = lines ? severalLines(v) : oneLine(v);
  if (!isVisible(s)) {
    if (optional) return "";
    throw new HttpError(400, `${field} is required.`);
  }
  if (s.length > max) throw new HttpError(400, `${field} is too long.`);
  return s;
}

export function cents(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) throw new HttpError(400, `${field} must be greater than zero.`);
  if (v > MAX_CENTS) throw new HttpError(400, `${field} is too large.`);
  return v;
}

export function date(v: unknown, field: string): string {
  if (!isDate(v)) throw new HttpError(400, `${field} must be a valid date.`);
  return v;
}

export { check, HttpError };
