import { PUSH_PORT } from "./app";
import type { Received } from "./push";

/**
 * A stand-in for the push services of browsers. A POST to /ok/<anything> is kept, and a GET there returns what came. The first part of the path
 * says how it answers.
 */
export function startFakePush() {
  const received = new Map<string, Received[]>();
  return Bun.serve({
    port: PUSH_PORT,
    hostname: "localhost",
    async fetch(req) {
      const { pathname, origin } = new URL(req.url);
      const list = received.get(pathname) ?? [];
      if (req.method === "GET") return Response.json(list);
      received.set(pathname, [...list, { headers: Object.fromEntries(req.headers), body: Buffer.from(await req.arrayBuffer()).toString("base64") }]);
      const [, kind, id] = pathname.split("/");
      if (kind === "gone") return new Response(null, { status: 410 });
      if (kind === "broken") return new Response("no", { status: 500 });
      if (kind === "redirect") return new Response(null, { status: 307, headers: { location: `${origin}/ok/${id}` } });
      if (kind === "slow") await Bun.sleep(8000);
      return new Response(null, { status: 201 });
    },
  });
}
