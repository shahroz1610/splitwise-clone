import type { LocalStack } from "./local-stack";

/** The newest email the local stack sent to this address: its 6-digit code, null if it has none, undefined if there's no email yet. */
export async function newestCode(stack: LocalStack, to: string): Promise<string | null | undefined> {
  const search = await fetch(`${stack.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  const { messages } = (await search.json()) as { messages: { ID: string }[] };
  if (!messages.length) return undefined;
  const mail = (await (await fetch(`${stack.mailUrl}/api/v1/message/${messages[0].ID}`)).json()) as { HTML: string };
  return mail.HTML.match(/>\s*(\d{6})\s*</)?.[1] ?? null;
}

/** Wait for an email to this address and return the code in it. */
export async function emailedCode(stack: LocalStack, to: string): Promise<string> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const code = await newestCode(stack, to);
    if (code) return code;
    if (code === null) throw new Error(`The email to ${to} has no 6-digit code in it.`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`No email for ${to} arrived within 15 seconds.`);
}
