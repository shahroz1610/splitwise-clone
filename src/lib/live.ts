import type { RealtimeChannel, RealtimeClient } from "@supabase/realtime-js";
import { ApiError, request, timeLimit } from "./request";
import type { LiveAccess } from "./types";

/** How long to wait before each new try, in seconds. After the last one it takes someone coming back to the page, or to the network. */
const RETRY_S = [1, 3, 10, 30, 60];
/** A connection that lasted this long was a good one, and the tries start over. */
const LASTED_MS = 60_000;
/** How long the page can be hidden before it stops listening. */
const HIDDEN_MS = 60_000;
/** How long an answer or a step of the connection may take. */
const ANSWER_MS = 10_000;
/**
 * How many seconds before a token runs out it's replaced. Realtime asks for one every 25 seconds, and closes the channel if it gets none in time. The server only
 * makes a new one in the last 90 seconds, so asking earlier would bring the same one.
 */
const RENEW_S = 80;

/**
 * Listen to whether a group changes, until the returned function is called. `onJoin` is called each time it starts to, because nobody says what was missed before
 * that. Without a connection, or if this isn't set up in the database yet, there's nothing to hear and nothing is said about it: the page works as it does without.
 * Only as `account`: if someone else is signed in by now, it stops and calls `onOtherAccount`.
 */
export function listen({
  groupId,
  account,
  onJoin,
  onChange,
  onOtherAccount,
}: {
  groupId: string;
  account: string;
  onJoin: () => void;
  onChange: () => void;
  onOtherAccount: () => void;
}): () => void {
  let isOver = false;
  let isOn = false;
  /** Goes up with each try, so that whatever still comes from an earlier one can be told apart. */
  let current = 0;
  let tries = 0;
  let joinedAt: number | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let hiding: ReturnType<typeof setTimeout> | undefined;
  let client: RealtimeClient | undefined;
  let channel: RealtimeChannel | undefined;
  let closing: Promise<unknown> = Promise.resolve();
  let access: (LiveAccess & { renewAt: number }) | undefined;
  let asking: Promise<void> | undefined;

  async function ask() {
    const next = await request<LiveAccess>("GET", "/api/live", undefined, timeLimit(ANSWER_MS));
    if (isOver) return;
    if (next.account !== account) {
      stop();
      onOtherAccount();
      return;
    }
    access = { ...next, renewAt: Date.now() + (next.valid_for - RENEW_S) * 1000 };
  }
  async function renew() {
    if (access && Date.now() < access.renewAt) return;
    asking ??= ask().finally(() => (asking = undefined));
    await asking;
  }

  async function connect() {
    drop();
    // The browser says when it's back.
    if (isOver || navigator.onLine === false) return;
    isOn = true;
    const mine = current;
    const isCurrent = () => mine === current;
    // Someone may have signed out in the meantime, or as someone else.
    if (access) access.renewAt = 0;
    try {
      await renew();
      await closing;
      if (!isCurrent()) return;
      // Only once there was an answer. If a part of the page can't be loaded, that isn't tried again until the whole page is.
      const { RealtimeClient } = await import("@supabase/realtime-js");
      if (!isCurrent()) return;
      client ??= new RealtimeClient(`${access!.url.replace(/^http/, "ws")}/realtime/v1`, {
        params: { apikey: access!.key },
        timeout: ANSWER_MS,
        // Trying again is up to this file.
        reconnectAfterMs: () => 2 ** 31 - 1,
        // It may still have been waiting for an answer when this stopped.
        heartbeatCallback: (status) => {
          if (status === "timeout" && isOver) disconnect();
        },
        accessToken: async () => {
          await renew().catch((err) => {
            // Signed out elsewhere. If it's something else, the token is still good for a moment, and this is asked again before it runs out.
            if (err instanceof ApiError && err.status === 401) drop();
          });
          return isOver ? null : access!.token;
        },
      });
      // Before joining, which would otherwise go without a token.
      await client.setAuth();
      if (!isCurrent()) return;
      channel = client.channel(`group:${groupId}`, { config: { private: true } });
      channel.on("broadcast", { event: "changed" }, () => isCurrent() && onChange());
      channel.subscribe((status) => {
        if (!isCurrent()) return;
        if (status !== "SUBSCRIBED") return fail();
        joinedAt = Date.now();
        onJoin();
      });
    } catch (err) {
      if (!isCurrent()) return;
      // Nobody is signed in any more. The page finds that out by itself.
      if (err instanceof ApiError && err.status === 401) drop();
      else fail();
    }
  }

  /** Stop listening for now. */
  function drop() {
    current++;
    isOn = false;
    clearTimeout(retry);
    if (joinedAt !== null && Date.now() - joinedAt > LASTED_MS) tries = 0;
    joinedAt = null;
    const left = channel;
    channel = undefined;
    if (!left || !client) return;
    closing = client.disconnect();
    // Not to tell the server, which knows by the above. The client would hand out this same channel again otherwise.
    void left.unsubscribe();
  }

  function fail() {
    drop();
    // Not all at the same moment, when a lot of them lost their connection together.
    if (tries < RETRY_S.length) retry = setTimeout(connect, RETRY_S[tries++] * 1000 * (0.75 + Math.random() / 2));
  }

  function wake() {
    if (document.hidden || isOn) return;
    tries = 0;
    void connect();
  }
  function onVisibility() {
    clearTimeout(hiding);
    if (document.hidden) hiding = setTimeout(drop, HIDDEN_MS);
    else wake();
  }

  /**
   * For good. After a connection that died without a word, the library connects again by itself when the page is shown, also without a channel, unless it's told once
   * more not to. It doesn't listen to that while the connection is still closing.
   */
  function disconnect() {
    void closing.then(() => client?.disconnect());
  }

  function stop() {
    isOver = true;
    drop();
    disconnect();
    clearTimeout(hiding);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("focus", wake);
    window.removeEventListener("online", wake);
    window.removeEventListener("offline", drop);
  }

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", wake);
  window.addEventListener("online", wake);
  // The browser may take long to notice that this is dead as well.
  window.addEventListener("offline", drop);
  if (document.hidden) hiding = setTimeout(drop, HIDDEN_MS);
  void connect();
  return stop;
}
