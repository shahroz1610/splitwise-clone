import { isDeepStrictEqual } from "node:util";
import { cleanImage } from "../../src/lib/image-file";
import { OPENROUTER_KEY, OPENROUTER_PORT } from "./app";
import { SECRET } from "./images";

/** What a request gets back. Without a status it's what the model says, and `content` is that as it is. */
export type FakeReply = { answer: object } | { content: string; finish_reason?: string } | { status: number; body: unknown; headers?: Record<string, string> } | { hangs: true };

export interface FakeRequest {
  headers: Record<string, string>;
  /** Everything but the photo, as text. */
  rest: string;
  /** What's wrong with it. Then it's refused, so whatever sent it fails. */
  problems: string[];
  /** Whether the app stopped waiting for the answer. */
  cancelled: boolean;
}

const HEADERS = [
  "accept",
  "accept-encoding",
  "accept-language",
  "authorization",
  "cache-control",
  "connection",
  "content-length",
  "content-type",
  "host",
  "pragma",
  "sec-fetch-mode",
  "user-agent",
];
const KEYS = ["max_tokens", "messages", "model", "provider", "reasoning", "response_format", "temperature"];

/** What the first request was apart from its photo. If all of them are the same, there can't be anything about someone in them. */
let first: string | null = null;

function check(headers: Record<string, string>, body: Record<string, unknown>, rest: string, image: Buffer): string[] {
  const max = Number(body.max_tokens);
  const same = cleanImage(image);
  first ??= rest;
  return Object.entries({
    "the key": headers.authorization !== `Bearer ${OPENROUTER_KEY}`,
    "other headers than it takes": Object.keys(headers).some((h) => !HEADERS.includes(h)),
    "other settings than it takes": !isDeepStrictEqual(Object.keys(body).sort(), KEYS),
    "the model": body.model !== "deepseek/deepseek-v4.1-flash-1214",
    "the rules for companies": !isDeepStrictEqual(body.provider, { zdr: true, data_collection: "deny", require_parameters: true }),
    "no limit for the answer": !(max > 0 && max <= 10_000),
    "text that isn't always the same": rest !== first,
    "a photo with more than the picture": !same || !image.equals(same.bytes) || image.includes(SECRET) || image.includes("Exif"),
  }).flatMap(([what, wrong]) => (wrong ? [what] : []));
}

/**
 * A stand-in for OpenRouter. What it says depends on the size of the photo, because that survives being made smaller and saved as another kind of file:
 * PUT /photos/<width>x<height> says what comes back for one, in order, and GET there returns the requests with it. It refuses what the real one
 * mustn't get. The app only uses it while its database is local, see src/lib/server/test-origin.ts.
 */
export function startFakeOpenRouter() {
  const photos = new Map<string, { replies: FakeReply[]; requests: FakeRequest[] }>();
  const error = (code: number, message: string) => Response.json({ error: { code, message } }, { status: code });
  return Bun.serve({
    port: OPENROUTER_PORT,
    hostname: "localhost",
    idleTimeout: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const [, kind, size] = pathname.split("/");
      if (kind === "photos") {
        if (req.method === "GET") return Response.json(photos.get(size)?.requests ?? []);
        if (photos.has(size)) return error(409, "Taken.");
        photos.set(size, { replies: (await req.json()) as FakeReply[], requests: [] });
        return Response.json({});
      }
      if (req.method !== "POST" || pathname !== "/api/v1/chat/completions") return error(404, "Not here.");

      const body = (await req.json()) as Record<string, unknown>;
      let image = Buffer.alloc(0);
      const rest = JSON.stringify(body, (key, value) => {
        const [, base64] = (key === "url" && /^data:image\/(?:jpeg|png|webp);base64,(.+)$/.exec(value)) || [];
        if (!base64) return value;
        image = Buffer.concat([image, Buffer.from(base64, "base64")]);
        return "<photo>";
      });
      const picture = cleanImage(image);
      const photo = photos.get(`${picture?.width}x${picture?.height}`);
      if (!photo) return error(400, "Nobody said what's on this photo.");
      const headers = Object.fromEntries(req.headers);
      const request: FakeRequest = { headers, rest, problems: check(headers, body, rest, image), cancelled: false };
      photo.requests.push(request);
      if (request.problems.length) return error(400, `Wrong: ${request.problems.join(", ")}`);
      const reply = photo.replies[photo.requests.length - 1];
      if (!reply) return error(500, "One more than expected.");
      if ("hangs" in reply) {
        await new Promise((resolve) => req.signal.addEventListener("abort", resolve));
        request.cancelled = true;
        return error(500, "Nobody's waiting.");
      }
      if ("status" in reply) return Response.json(reply.body, { status: reply.status, headers: reply.headers });
      const content = "answer" in reply ? JSON.stringify(reply.answer) : reply.content;
      return Response.json({
        id: "gen-1",
        model: body.model,
        choices: [{ index: 0, finish_reason: ("finish_reason" in reply && reply.finish_reason) || "stop", message: { role: "assistant", content } }],
        usage: { prompt_tokens: 1500, completion_tokens: 300, cost: 0.0004 },
      });
    },
  });
}
