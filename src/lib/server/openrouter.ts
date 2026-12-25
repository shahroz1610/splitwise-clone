import type { ImageFile } from "../image-file";
import { ANSWER_SCHEMA, INSTRUCTIONS, parseAnswer, type ReceiptAnswer } from "./receipt";
import { testOrigin } from "./test-origin";

// Sends a photo of a receipt to OpenRouter, which passes it on to a company that runs the model.

const MODEL = "deepseek/deepseek-v4.1-flash-1214";

/** How much the model thinks before it answers. Not tried out on real receipts yet: `bun run try-scan` compares them. */
export type Effort = "none" | "low";
const EFFORT: Effort = "none";

/** The most it may answer, which also caps what a photo can cost. A line takes about 45 tokens, so this is well over 100 items. */
const MAX_TOKENS = 8192;
/** For everything together, in milliseconds. The route may take a little longer than that, see its maxDuration. */
const TIME_LIMIT = 45_000;
/** The most that's read of an answer, in bytes. What was asked for is far smaller. */
const MAX_ANSWER = 1_000_000;
/** A second try only makes sense with this much time left. */
const RETRY_TIME = 15_000;

/** Why there's no answer. `detail` is for the log. */
export interface Failure {
  reason: "setup" | "no_host" | "busy" | "timeout" | "refused" | "too_long" | "invalid" | "unavailable" | "limit";
  detail: string;
  /** Not worth another try, although the answer can't be used. */
  final?: true;
}
export type Reading = ({ answer: ReceiptAnswer } | { failure: Failure }) & { /** What OpenRouter says it cost, in dollars. */ cost: number };

/** All that's sent: the instructions, which are always the same, and the photo. */
export function requestBody(image: ImageFile, effort: Effort = EFFORT) {
  return {
    model: MODEL,
    messages: [
      { role: "system", content: INSTRUCTIONS },
      {
        role: "user",
        content: [
          { type: "text", text: "Copy this receipt." },
          { type: "image_url", image_url: { url: `data:${image.type};base64,${Buffer.from(image.bytes).toString("base64")}` } },
        ],
      },
    ],
    response_format: { type: "json_schema", json_schema: { name: "receipt", strict: true, schema: ANSWER_SCHEMA } },
    // Only companies that keep nothing, don't learn from it, and support everything here. If there are none it fails, and that's how it should be.
    provider: { zdr: true, data_collection: "deny", require_parameters: true },
    reasoning: { effort },
    temperature: 0,
    max_tokens: MAX_TOKENS,
  };
}

/** What went wrong, from the status and the error OpenRouter describes. */
function failureOf(status: number, error: Record<string, unknown>): Failure {
  const metadata = (error.metadata ?? {}) as Record<string, unknown>;
  const type = String(metadata.error_type ?? "");
  // Not all of it: `metadata.raw` can have parts of what was sent.
  const detail = [status, type, metadata.limit_source, metadata.provider_name, String(error.message ?? "").slice(0, 300)].filter(Boolean).join(" ");
  const reason = (): Failure["reason"] => {
    if (type === "content_policy_violation" || type === "refusal") return "refused";
    if (type === "max_tokens_exceeded" || type === "context_length_exceeded") return "too_long";
    // The photo is too big for whoever runs the model, or not something it can use.
    if (status === 413 || status === 422) return "refused";
    // Too much at once for the credit there is, which passes.
    if (status === 429 || type === "provider_overloaded" || (status === 402 && metadata.limit_source === "openrouter_in_flight_budget")) return "busy";
    if ([400, 401, 402, 403].includes(status)) return type.includes("image") ? "refused" : "setup";
    // None that keeps nothing and supports everything.
    if (status === 404 || status === 503) return "no_host";
    if (status === 408 || status === 504) return "timeout";
    return "unavailable";
  };
  return { reason: reason(), detail };
}

/** The text of an answer, or null if it's longer than any that can be used. The rest isn't waited for. */
async function readText(res: Response): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_ANSWER) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

function parse(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
}

async function askOnce(image: ImageFile, key: string, effort: Effort | undefined, signal: AbortSignal): Promise<Reading> {
  let cost = 0;
  const failed = (failure: Failure) => ({ failure, cost });
  const res = await fetch(`${testOrigin("OPENROUTER_TEST_ORIGIN", process.env) ?? "https://openrouter.ai"}/api/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(requestBody(image, effort)),
    // Neither the photo nor the key goes anywhere else.
    redirect: "manual",
    cache: "no-store",
    signal,
  });
  const text = await readText(res);
  if (text === null && res.ok) return failed({ reason: "invalid", detail: `more than ${MAX_ANSWER} bytes`, final: true });
  const data = parse(text) as {
    error?: object;
    choices?: { error?: object; finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown } }[];
    usage?: { cost?: unknown };
  } | null;
  if (typeof data?.usage?.cost === "number") cost = data.usage.cost;
  const choice = data?.choices?.[0];
  // It can also fail halfway, and then the status is still 200.
  const error = (data?.error ?? choice?.error) as Record<string, unknown> | undefined;
  if (!res.ok || error) return failed(failureOf(res.ok ? Number(error?.code) || 500 : res.status, error ?? {}));
  if (choice?.finish_reason === "length") return failed({ reason: "too_long", detail: `more than ${MAX_TOKENS} tokens` });
  if (choice?.finish_reason === "content_filter" || choice?.message?.refusal) return failed({ reason: "refused", detail: "by the model" });
  const answer = parseAnswer(choice?.message?.content);
  // What it says instead isn't logged: it's about someone's receipt.
  return answer ? { answer, cost } : failed({ reason: "invalid", detail: "not what the schema asks for" });
}

/**
 * Have a photo read. An answer that can't be used gets one more try, anything else none. `claim` is asked before each, because each costs money, and gives a
 * failure if there's to be none. Throws only if `cancelled` says that nobody is waiting any more, which not every host of the app can tell.
 */
export async function askAboutReceipt(
  image: ImageFile,
  key: string,
  { claim, cancelled, effort, timeLimit = TIME_LIMIT }: { claim: () => Promise<Failure | null>; cancelled?: AbortSignal; effort?: Effort; timeLimit?: number },
): Promise<Reading> {
  const end = Date.now() + timeLimit;
  const signal = AbortSignal.any([AbortSignal.timeout(timeLimit), ...(cancelled ? [cancelled] : [])]);
  const attempt = async (): Promise<Reading> => {
    const limit = await claim();
    if (limit) return { failure: limit, cost: 0 };
    cancelled?.throwIfAborted();
    try {
      return await askOnce(image, key, effort, signal);
    } catch (err) {
      cancelled?.throwIfAborted();
      if (signal.aborted) return { failure: { reason: "timeout", detail: `nothing after ${timeLimit} ms` }, cost: 0 };
      return { failure: { reason: "unavailable", detail: err instanceof Error ? `${err.name} ${err.message}` : "" }, cost: 0 };
    }
  };
  const first = await attempt();
  if (!("failure" in first) || first.failure.reason !== "invalid" || first.failure.final || end - Date.now() < Math.min(RETRY_TIME, timeLimit / 2)) return first;
  const second = await attempt();
  // Without a scan left for it, the first one still only failed because of its answer.
  return { ...("failure" in second && second.failure.reason === "limit" ? first : second), cost: first.cost + second.cost };
}
