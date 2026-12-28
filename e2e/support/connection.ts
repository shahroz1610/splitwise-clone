import { createServer, type IncomingMessage, request, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { BrowserContext, Page } from "@playwright/test";
import { PORT } from "./app";
import { test as base, expect } from "./browser";

/** "lost" does what was asked, and then the connection breaks off before the answer. "hangs" never gets there, and there's no answer either. */
type Happens = "lost" | "hangs" | { status: number; body: string; type?: string } | null;

/**
 * Between the browser and the app, for everything including what the service worker asks for, which `page.route` and `setOffline` don't get to see. It has an
 * address of its own, so each test can break its own.
 */
export class Connection {
  /** Whether there is one. */
  up = true;
  /** What happens to a request, if it's something else than an answer from the app. */
  happens: (method: string, path: string) => Happens = () => null;
  /** Every request that got through to the app, like "POST /api/groups/…/expenses". */
  readonly arrived: string[] = [];
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;

  constructor() {
    this.server = createServer((req, res) => this.answer(req, res));
    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
  }

  private answer(req: IncomingMessage, res: ServerResponse) {
    if (!this.up) return req.socket.destroy();
    const [method, path] = [req.method!, req.url!.split("?")[0]];
    const instead = this.happens(method, path);
    if (instead === "hangs") return;
    if (instead && instead !== "lost") {
      res.writeHead(instead.status, { "content-type": instead.type ?? "application/json" });
      return res.end(instead.body);
    }
    this.arrived.push(`${method} ${path}`);
    const onward = request({ port: PORT, host: "localhost", method, path: req.url, headers: req.headers }, (answer) => {
      if (instead === "lost" || !this.up) {
        answer.resume();
        answer.on("end", () => req.socket.destroy());
        return;
      }
      res.writeHead(answer.statusCode!, answer.rawHeaders);
      answer.pipe(res);
    });
    onward.on("error", () => req.socket.destroy());
    req.pipe(onward);
  }

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, "localhost", resolve));
    return `http://localhost:${(this.server.address() as AddressInfo).port}`;
  }

  /** No network at all, which the browser notices. */
  async cut(context: BrowserContext) {
    this.up = false;
    for (const socket of this.sockets) socket.destroy();
    await context.setOffline(true);
  }

  async restore(context: BrowserContext) {
    this.up = true;
    await context.setOffline(false);
  }

  stop() {
    for (const socket of this.sockets) socket.destroy();
    this.server.close();
  }
}

/** With the connection as above, in the app as it is when it's installed unless a test says otherwise. */
export const test = base.extend<{ connection: Connection; installed: boolean }>({
  installed: [true, { option: true }],
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads from it what the fixture needs
  connection: async ({}, provide) => {
    const connection = new Connection();
    await provide(connection);
    connection.stop();
  },
  baseURL: async ({ connection }, provide) => provide(await connection.start()),
  context: async ({ context, installed }, provide) => {
    // What it's called on iPhones. Chrome has no way to pretend.
    if (installed) await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
    await provide(context);
  },
});
export { expect };

/** What's on the device, without creating anything. */
export const onDevice = (page: Page) =>
  page.evaluate(async () => {
    const nothing = { copies: [] as string[], waiting: [] as { id: string; account: string }[] };
    if (!(await indexedDB.databases()).some((d) => d.name === "splitwisely")) return nothing;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const asked = indexedDB.open("splitwisely");
      asked.onsuccess = () => resolve(asked.result);
      asked.onerror = () => reject(asked.error);
    });
    const all = (name: string) =>
      new Promise<unknown[]>((resolve) => {
        const asked = db.transaction(name).objectStore(name).getAll();
        asked.onsuccess = () => resolve(asked.result);
      });
    try {
      return { copies: ((await all("copies")) as { path: string }[]).map((c) => c.path).sort(), waiting: (await all("waiting")) as typeof nothing.waiting };
    } finally {
      db.close();
    }
  });

/** Until the service worker is in charge and has the page for later, and there's a copy of what these answered. */
export async function untilKept(page: Page, ...paths: string[]) {
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/offline")))).toBe(true);
  await expect.poll(async () => (await onDevice(page)).copies).toEqual(expect.arrayContaining(paths));
}
