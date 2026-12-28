import { afterEach, expect, spyOn, test } from "bun:test";
import { ApiError, NoAnswer, request, timeLimit } from "./request";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const answer = (reply: () => Promise<Response>) => (globalThis.fetch = reply as unknown as typeof fetch);
const failure = (signal?: AbortSignal) =>
  request("GET", "/api/groups", undefined, signal).then(
    () => null,
    (err) => err,
  );

test("what the server says is an answer, with all it said", async () => {
  answer(async () => Response.json({ error: "Not yours.", code: "x" }, { status: 404 }));
  expect(await failure()).toMatchObject({ status: 404, message: "Not yours.", details: { code: "x" } });
  // An error page of the hosting, say.
  answer(async () => new Response("<html>", { status: 502 }));
  expect(await failure()).toBeInstanceOf(ApiError);
});

test("no connection, one that breaks off, and a page of something in between are none", async () => {
  answer(async () => Promise.reject(new TypeError("Failed to fetch")));
  expect(await failure()).toBeInstanceOf(NoAnswer);
  for (const status of [200, 401, 404]) {
    answer(async () => new Response('{"id": "cut o', { status }));
    expect(await failure()).toBeInstanceOf(NoAnswer);
  }
});

test("a change that wasn't answered may be saved, unless there was no network at all", async () => {
  answer(async () => Promise.reject(new TypeError("Failed to fetch")));
  const says = (method: string) => request(method, "/api/groups").catch((err) => err.message);
  const [none, saved] = ["There's no connection. Try again once you're online.", "There was no answer, so this may be saved or not. Try again once you're online."];
  expect(await Promise.all(["GET", "POST", "PUT", "PATCH", "DELETE"].map(says))).toEqual([none, none, saved, saved, saved.replace("saved", "done")]);
  const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
  expect(await says("PUT")).toBe(none);
  if (online) Object.defineProperty(navigator, "onLine", online);
  else Reflect.deleteProperty(navigator, "onLine");
});

test("taking too long is none either, but giving up on purpose is something else", async () => {
  globalThis.fetch = ((_path: string, { signal }: RequestInit) =>
    new Promise((_, reject) => {
      if (signal!.aborted) reject(signal!.reason);
      signal!.addEventListener("abort", () => reject(signal!.reason));
    })) as unknown as typeof fetch;
  expect(await failure(timeLimit(5))).toBeInstanceOf(NoAnswer);
  expect(await failure(AbortSignal.abort())).toMatchObject({ name: "AbortError" });
});

test("once someone signed out nothing comes back any more, and nothing new is asked", async () => {
  // One of its own, because nothing gets through it afterwards.
  const { request, stopRequests }: typeof import("./request") = await import(`./request?${"over"}`);
  const stopped: string[] = [];
  let answerIt = (_: Response) => {};
  globalThis.fetch = ((path: string, { signal }: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      answerIt = resolve;
      signal!.addEventListener("abort", () => {
        stopped.push(path);
        reject(signal!.reason);
      });
    })) as unknown as typeof fetch;
  const ended: string[] = [];
  const ask = (name: string) =>
    void request("GET", `/${name}`).then(
      () => ended.push(name),
      () => ended.push(name),
    );
  ask("before");
  stopRequests();
  answerIt(Response.json({}));
  const asked = spyOn(globalThis, "fetch");
  ask("after");
  await Bun.sleep(5);
  expect([stopped, ended]).toEqual([["/before"], []]);
  expect(asked).toHaveBeenCalledTimes(0);
});
