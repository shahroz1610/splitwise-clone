import { BASE_URL } from "./app";

export interface Reply {
  status: number;
  /** Raw body, for comparing answers byte for byte. */
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON of whichever route was called
  data: any;
  headers: Headers;
}

/** An HTTP client with its own cookies, like one browser. */
export class Client {
  readonly cookies = new Map<string, string>();

  async send(method: string, path: string, body?: unknown): Promise<Reply> {
    const res = await fetch(BASE_URL + path, {
      method,
      headers: {
        cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (!value || /max-age=0(;|$)/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, text, data, headers: res.headers };
  }

  /** For steps that have to work before the actual check. Returns the response data. */
  async must(method: string, path: string, body?: unknown) {
    const reply = await this.send(method, path, body);
    if (reply.status !== 200) throw new Error(`${method} ${path} answered ${reply.status}: ${reply.text.slice(0, 300)}`);
    return reply.data;
  }
}
