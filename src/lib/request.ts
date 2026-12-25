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

/** What a request sends: JSON, or a file as it is. */
export type RequestBody = Record<string, unknown> | Blob;

/** Call one of our JSON endpoints from the browser. Throws ApiError with the server's message when it fails. */
export async function request<T = unknown>(method: string, path: string, body?: RequestBody, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    signal,
    ...(method !== "GET" &&
      (body instanceof Blob ? { headers: { "content-type": body.type }, body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })),
  });
  const data = await res.json().catch(() => ({}));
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
