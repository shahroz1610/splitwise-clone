import "server-only";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Sent along, for what the page has to tell apart. */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
