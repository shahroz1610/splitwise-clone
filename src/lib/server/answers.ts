// For reading what services of others answer with, which can be anything.

/** The text of an answer, or null if it's more than `max` bytes. The rest isn't waited for. */
export async function readText(res: Response, max: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

/** What a text says as JSON, or null if it isn't any. */
export function parseJson(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
}
