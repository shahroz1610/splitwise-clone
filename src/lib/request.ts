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
  constructor() {
    super("There's no connection. Try again once you're online.");
  }
}

/** Gives a request up after some time, as if there was no answer. */
export function timeLimit(ms: number): AbortSignal {
  const limit = new AbortController();
  setTimeout(() => limit.abort(new DOMException("It took too long.", "TimeoutError")), ms);
  return limit.signal;
}

/** What a request sends: JSON, or a file as it is. */
export type RequestBody = Record<string, unknown> | Blob;

/** Call one of our JSON endpoints from the browser. Throws ApiError with the server's message when it fails, and NoAnswer if there wasn't any. */
export async function request<T = unknown>(method: string, path: string, body?: RequestBody, signal?: AbortSignal): Promise<T> {
  const noAnswer = (err: unknown) => (signal?.aborted && signal.reason?.name !== "TimeoutError" ? err : new NoAnswer());
  const res = await fetch(path, {
    method,
    cache: "no-store",
    signal,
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
