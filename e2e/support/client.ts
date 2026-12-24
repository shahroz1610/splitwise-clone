import { BASE_URL } from "./app";

export interface Reply {
  status: number;
  /** Raw body, for comparing answers byte for byte. */
  text: string;
  bytes: Uint8Array;
  // biome-ignore lint/suspicious/noExplicitAny: JSON of whichever route was called
  data: any;
  headers: Headers;
}

/** An HTTP client with its own cookies, like one browser. */
export class Client {
  readonly cookies = new Map<string, string>();

  /** The body is sent as JSON, or as it is if it's a Blob. */
  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(BASE_URL + path, {
      method,
      headers: {
        cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...(body !== undefined && { "content-type": body instanceof Blob ? body.type : "application/json" }),
        ...headers,
      },
      body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
      redirect: "manual",
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (!value || /max-age=0(;|$)/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, text, bytes, data, headers: res.headers };
  }

  /** For steps that have to work before the actual check. Returns the response data. */
  async must(method: string, path: string, body?: unknown) {
    const reply = await this.send(method, path, body);
    if (reply.status !== 200) throw new Error(`${method} ${path} answered ${reply.status}: ${reply.text.slice(0, 300)}`);
    return reply.data;
  }
}
