import "server-only";
import type { PickLink, PickView } from "../types";
import type { Viewer } from "./auth";
import { requireExpense } from "./expense";
import { check, errorResponse, HttpError, isJson, json, readBytes } from "./http";
import { picksStarted } from "./notify";
import { isUuid } from "./rows";
import { db } from "./supabase";

/** Enough for every item of the longest bill, twice. */
const MAX_BODY = 16 * 1024;

/** What the database gives out as the version of a bill. */
const isVersion = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

/** The link of an expense, for someone in the group. */
export async function loadPickLink(expenseId: string, viewer: Viewer): Promise<{ link: PickLink | null }> {
  await requireExpense(expenseId, viewer);
  return { link: check(await db().rpc("expense_picks", { p_group_id: viewer.group.id, p_expense_id: expenseId })) as PickLink | null };
}

/** Make one, or replace the one there is. */
export async function makePickLink(expenseId: string, replace: boolean, viewer: Viewer) {
  const { group, member } = viewer;
  const made =
    isUuid(expenseId) &&
    check(await db().rpc("make_pick_link", { p_group_id: group.id, p_expense_id: expenseId, p_member_id: member.id, p_actor_name: member.name, p_replace: replace }));
  if (!made) throw new HttpError(404, "Expense not found, or it isn't split by item any more.");
  return loadPickLink(expenseId, viewer);
}

export async function removePickLink(expenseId: string, { group, member }: Viewer) {
  const removed = isUuid(expenseId) && check(await db().rpc("remove_pick_link", { p_group_id: group.id, p_expense_id: expenseId, p_actor_name: member.name }));
  if (!removed) throw new HttpError(404, "This link was already turned off, or its picks were used.");
}

/*
 * The rest is for anyone who has a link. Nobody is signed in, so the token is all there is to go by. It's only ever sent in a body, and must never be logged.
 */

type PickRequest = Record<string, unknown> & { token: string };

/** Make a route handler. An error nobody expected could say anything, so it's only described in the log. */
export function pickRoute(answer: (body: PickRequest) => Promise<PickView>) {
  return async (req: Request) => {
    try {
      return json(await answer(await readPickRequest(req)));
    } catch (err) {
      if (err instanceof HttpError && err.status < 500) return errorResponse(err);
      const text = err instanceof Error ? (err.stack ?? err.message) : String(err);
      console.error(text.replace(TOKEN, "<token>"));
      return json({ error: "Something went wrong. Try again in a moment." }, 500);
    }
  };
}

const TOKEN = /[0-9a-f]{32}/gi;

/** Read a request that comes with a token. */
async function readPickRequest(req: Request): Promise<PickRequest> {
  if (!isJson(req)) throw new HttpError(415, "Send JSON.");
  const bytes = await readBytes(req, MAX_BODY, "That's too much at once.");
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {}
  const token = (body as { token?: unknown } | null | undefined)?.token;
  if (typeof token !== "string" || !/^[0-9a-f]{32}$/.test(token)) throw noLink();
  return { ...(body as object), token };
}

/** The same for a link that ended, however it did, and one that never existed. */
const noLink = () => new HttpError(404, "This link doesn't work any more. Ask whoever sent it to you for a new one.");

export async function openPickLink({ token }: PickRequest): Promise<PickView> {
  const view = check(await db().rpc("open_pick_link", { p_token: token })) as PickView | null;
  if (!view) throw noLink();
  return view;
}

/** Replace what someone picked. If that can't be done, the answer has what the link shows by now. */
export async function savePicks({ token, member_id, item_ids, version, seen }: PickRequest): Promise<PickView> {
  if (!isUuid(member_id)) throw new HttpError(400, "Choose who you are.");
  const isList = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.length <= 100 && ids.every(isUuid) && new Set(ids).size === ids.length;
  if (!isList(item_ids) || !isList(seen) || !isVersion(version)) throw new HttpError(400, "Choose what you had.");
  const saved = check(await db().rpc("save_picks", { p_token: token, p_member_id: member_id, p_item_ids: item_ids, p_version: version, p_seen: seen })) as {
    result: "saved" | "changed" | "taken" | "busy";
    view: PickView;
    first?: boolean;
    group_id: string;
    expense_id: string;
    made_by: string | null;
  } | null;
  if (!saved) throw noLink();
  const { result, view } = saved;
  if (result === "busy") throw new HttpError(429, "Too much is being saved here at the moment. Try again in a minute.");
  if (result !== "saved") {
    throw new HttpError(409, result === "taken" ? "Someone else just picked for the same person." : "The bill or the group was changed in the meantime.", { code: result, view });
  }
  if (saved.first) picksStarted(saved.group_id, saved.expense_id, saved.made_by, view.people.find((p) => p.id === member_id)?.name ?? "someone");
  return view;
}
