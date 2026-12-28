// Loaded into the app that the tests run against, see run.ts. The app doesn't print what it was asked for, and if a page never loads it matters whether the
// request for it, or for what it shows, arrived, and whether it was answered.
import http from "node:http";

const { createServer } = http;
let count = 0;
http.createServer = ((...args: Parameters<typeof createServer>) => {
  const server = createServer(...args);
  server.on("request", (req, res) => {
    const path = req.url!.split("?")[0];
    if (path.startsWith("/_next/")) return;
    const [n, started] = [++count, performance.now()];
    const print = (what: string) => console.log(`[request ${n}] ${new Date().toISOString()} ${what}`);
    // The prefetch of a link has the same address as the page.
    print(`${req.method} ${path}${req.headers.rsc ? " (data)" : ""}`);
    res.on("close", () => print(`${res.writableFinished ? `answered ${res.statusCode}` : "broke off"} after ${Math.round(performance.now() - started)}ms`));
  });
  return server;
}) as typeof createServer;
