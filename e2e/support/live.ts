import { type RealtimeChannel, RealtimeClient } from "@supabase/realtime-js";
import { sql } from "./database";
import { type Group, stack } from "./fixtures";

/** How long anything here may take. Being refused alone takes Realtime about five seconds. */
const LIMIT_MS = 15_000;

/** Give up on something that never happens. */
function inTime<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: Timer | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took too long.`)), LIMIT_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** A websocket of its own, as a browser has it, on the channel of a group or whatever else it's told to try. */
export class Listener {
  /** Everything it was sent, in this order. */
  private readonly heard: { event: string; payload: Record<string, unknown> }[] = [];
  private readonly client: RealtimeClient;
  private readonly isPrivate: boolean;
  readonly channel: RealtimeChannel;
  /** What came of joining: "SUBSCRIBED", or why it didn't work. */
  readonly joined: Promise<string>;
  /** Once the server puts it out. */
  readonly ended: Promise<void>;

  constructor(
    private readonly topic: string,
    token: string | null,
    { isPrivate = true, key = stack.anonKey } = {},
  ) {
    this.isPrivate = isPrivate;
    const client = new RealtimeClient(`${stack.apiUrl.replace(/^http/, "ws")}/realtime/v1`, { params: { apikey: key }, reconnectAfterMs: () => 2 ** 31 - 1 });
    const channel = client.channel(topic, { config: { private: isPrivate, broadcast: { ack: true, self: false } } });
    channel.on("broadcast", { event: "*" }, ({ event, payload }) => this.heard.push({ event, payload }));
    const joined = Promise.withResolvers<string>();
    const ended = Promise.withResolvers<void>();
    // Before joining, which would otherwise go without a token.
    void (token ? client.setAuth(token) : Promise.resolve()).then(() =>
      channel.subscribe((status, error) => {
        joined.resolve(status === "SUBSCRIBED" ? status : `${status}: ${error?.message}`);
        if (status !== "SUBSCRIBED") ended.resolve();
      }),
    );
    this.client = client;
    this.channel = channel;
    this.joined = inTime(joined.promise, `Joining ${topic}`);
    this.ended = ended.promise;
  }

  /** Send something as the database does, to know when everything before it has arrived. */
  private mark = (mark: string) => sql`select realtime.send(jsonb_build_object('mark', ${mark}::text), 'mark', ${this.topic}, ${this.isPrivate})`;

  /** Until what's sent arrives here. Right after the first one has joined, Realtime may not pass anything on yet. */
  async ready() {
    const status = await this.joined;
    if (status !== "SUBSCRIBED") throw new Error(status);
    for (const deadline = Date.now() + LIMIT_MS; !this.heard.length; await Bun.sleep(50)) {
      if (Date.now() > deadline) throw new Error("Nothing arrives.");
      await this.mark("ready");
    }
    await this.since();
    return this;
  }

  /** What it was sent since the last time this was asked, up to now. The id is Realtime's own, and another one each time. */
  async since() {
    const last = crypto.randomUUID();
    await this.mark(last);
    const at = () => this.heard.findIndex((m) => m.payload.mark === last);
    for (const deadline = Date.now() + LIMIT_MS; at() < 0; await Bun.sleep(5)) if (Date.now() > deadline) throw new Error("Nothing arrives any more.");
    return this.heard
      .splice(0, at() + 1)
      .filter((m) => m.event !== "mark")
      .map(({ event, payload: { id, ...rest } }) => ({ event, hasId: typeof id === "string", rest }));
  }

  /** Have the server look at this one again, as when a browser's token is renewed. */
  renew = (token: string) => this.client.setAuth(token);

  leave = () => this.client.disconnect();
}

export const topicOf = (group: Group) => `group:${group.id}`;
