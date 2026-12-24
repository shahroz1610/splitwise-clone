import { authClient } from "@/lib/server/auth";
import { readBody } from "@/lib/server/http";
import { unsubscribe } from "@/lib/server/push";

/** Also turns off the notifications of this browser, whose address is in the body, so that the next person on it doesn't get them. */
export async function POST(req: Request) {
  await unsubscribe((await readBody(req)).endpoint).catch((err) => console.error("turning off notifications failed", err));
  const supabase = await authClient();
  await supabase.auth.signOut();
  return Response.json({ ok: true });
}
