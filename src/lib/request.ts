import { useCallback, useRef } from "react";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** What else the server said, such as a code. */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** There was no answer: no connection, one that broke off, or it took too long. What was sent may have arrived all the same. */
export class NoAnswer extends Error {
  constructor(
    message = "There's no connection. Try again once you're online.",
    /** Whether a change may have been saved all the same. */
    readonly isUnsure = false,
  ) {
    super(message);
  }
}

/** Gives a request up after some time, as if there was no answer. */
export function timeLimit(ms: number): AbortSignal {
  const limit = new AbortController();
  setTimeout(() => limit.abort(new DOMException("It took too long.", "TimeoutError")), ms);
  return limit.signal;
}

const underWay = new Set<AbortController>();
let isOver = false;

/** Someone signed out, and the page is about to be left. Nothing that's still under way may come back: with any answer the server can renew the sign-in. */
export function stopRequests() {
  isOver = true;
  for (const stop of underWay) stop.abort();
}

/** What a request sends: JSON, or a file as it is. */
export type RequestBody = Record<string, unknown> | Blob;

/** Call one of our JSON endpoints from the browser. Throws ApiError with the server's message when it fails, and NoAnswer if there wasn't any. */
export async function request<T = unknown>(method: string, path: string, body?: RequestBody, signal?: AbortSignal): Promise<T> {
  if (isOver) return new Promise(() => {});
  const stop = new AbortController();
  underWay.add(stop);
  const onAbort = () => stop.abort(signal!.reason);
  if (signal?.aborted) onAbort();
  signal?.addEventListener("abort", onAbort);
  try {
    return await send<T>(method, path, body, signal, stop.signal);
  } catch (err) {
    // Whoever waits for it is about to be gone, and has nothing to say about it any more.
    if (isOver) return new Promise(() => {});
    throw err;
  } finally {
    underWay.delete(stop);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function send<T>(method: string, path: string, body: RequestBody | undefined, signal: AbortSignal | undefined, stop: AbortSignal): Promise<T> {
  // Browsers are right about there being no network at all: then it surely didn't get through. A new one is up to whoever adds it.
  const maybe = navigator.onLine !== false && { PUT: "saved", PATCH: "saved", DELETE: "done" }[method];
  const noAnswer = (err: unknown) => {
    if (signal?.aborted && signal.reason?.name !== "TimeoutError") return err;
    return maybe ? new NoAnswer(`There was no answer, so this may be ${maybe} or not. Try again once you're online.`, true) : new NoAnswer();
  };
  const res = await fetch(path, {
    method,
    cache: "no-store",
    signal: stop,
    ...(method !== "GET" &&
      (body instanceof Blob ? { headers: { "content-type": body.type }, body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })),
  }).catch((err) => {
    throw noAnswer(err);
  });
  const data = await res.json().catch((err) => {
    // Cut off in the middle, or from something in between that isn't this app, like the sign-in page of a hotel's Wi-Fi. The app itself always says in
    // JSON that someone is signed out or that something is gone.
    if (res.ok || res.status === 401 || res.status === 404) throw noAnswer(err);
    return {};
  });
  if (!res.ok) throw new ApiError(res.status, data.error ?? "Something went wrong.", data);
  return data as T;
}

/**
 * Tells the newest of several overlapping requests apart from the rest. Call the returned function when one starts;
 * it gives back a check that turns false as soon as another has started, so a slow old response can be ignored.
 */
export function useLatest() {
  const count = useRef(0);
  return useCallback(() => {
    const mine = ++count.current;
    return () => mine === count.current;
  }, []);
}
