/** Sends the expenses that were added without a connection, see kept.ts. */
import { changeWaiting, type Waiting, waitingOf } from "./kept";
import { ApiError, request, timeLimit } from "./request";
import type { ExpenseInput, GroupList, SentAs } from "./types";

/** What an expense is sent as. The answer is the same however often that happens. */
export const sentAs = ({ input, ...sent }: SentAs & { input: ExpenseInput }) => ({ ...input, sent });

let sending = false;

/**
 * Send what this account has waiting, one after the other. Call it when it's known that there's a connection and who is signed in. What can't be saved is
 * marked with the reason, and the others go on. Returns the groups that got something.
 */
export async function sendWaiting(account: string): Promise<Set<string>> {
  const sent = new Set<string>();
  if (sending) return sent;
  sending = true;
  try {
    const all = async () => {
      for (const item of (await waitingOf(account)) ?? []) {
        if (item.refused) continue;
        const result = await sendOne(item);
        if (result === "stop") break;
        if (result === "sent") sent.add(item.group);
      }
    };
    // Another tab may be at it. It would come to the same, only with twice the requests.
    if (navigator.locks) await navigator.locks.request("splitwisely-sending", { ifAvailable: true }, (lock) => (lock ? all() : undefined));
    else await all();
  } finally {
    sending = false;
  }
  return sent;
}

async function sendOne(waiting: Waiting): Promise<"sent" | "not sent" | "stop"> {
  const item = await changeWaiting(waiting, { tried: true });
  // Corrected or discarded by now, or the storage doesn't work any more.
  if (!item) return "not sent";
  const { id, account, currency, group, input, insisted } = item;
  try {
    const answer = await request<{ id?: unknown }>("POST", `/api/groups/${group}/expenses`, sentAs({ id, account, currency, waited: !insisted, input }), timeLimit(20_000));
    if (typeof answer.id !== "string") return "stop";
    await changeWaiting(item, null);
    return "sent";
  } catch (err) {
    // Without an answer the others won't get one either, and what's for this account can't be sent while it isn't signed in.
    if (!(err instanceof ApiError) || err.status === 401 || err.details.code === "other_account") return "stop";
    const { status, message, details } = err;
    // One without a message isn't from the app, but from something in between, and says nothing about the expense.
    const passes = status >= 500 || status === 408 || status === 429 || typeof details.error !== "string";
    if (passes) await changeWaiting(item, { problem: message });
    else if (status !== 404)
      await changeWaiting(item, {
        problem: null,
        refused: { message, code: details.code as string | undefined, saved: details.id as string | null | undefined, seen: details.seen as string | undefined },
      });
    else {
      // Also the answer if someone else signed in just now.
      const list = await request<GroupList>("GET", "/api/groups", undefined, timeLimit(20_000)).catch(() => null);
      if (list?.viewer.account !== account) return "stop";
      if (!list.groups.some((g) => g.id === group))
        await changeWaiting(item, { problem: null, refused: { message: "The group doesn't exist any more, or you're no longer in it.", code: "no_group" } });
    }
    return "not sent";
  }
}
