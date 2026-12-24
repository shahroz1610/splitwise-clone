import { authClient, getUser, isLiveSession } from "@/lib/server/auth";
import { json, readBody } from "@/lib/server/http";
import { unsubscribe, unsubscribeAccount } from "@/lib/server/push";

/**
 * End this sign-in, or with `everywhere` all of the account's. That also turns off the notifications that belong to it, and the ones of
 * this browser, whose address is in the body, so that the next person on it doesn't get them.
 */
export async function POST(req: Request) {
  const { endpoint, everywhere } = await readBody(req);
  const all = everywhere === true;
  const user = await getUser();
  const off = await Promise.allSettled([unsubscribe(endpoint), user && unsubscribeAccount(user, all)]);
  for (const r of off) if (r.status === "rejected") console.error("turning off notifications failed", r.reason);

  const supabase = await authClient();
  // With a sign-in that has ended the Auth server ends no others, and the library takes that answer for success.
  const live = !all || (user && (await isLiveSession(user).catch(() => false)));
  const { error } = live ? await supabase.auth.signOut({ scope: all ? "global" : "local" }) : { error: "this one has ended already" };
  if (!error) return json({ ok: true });
  console.error("ending the session failed", error);
  // Whatever happened there, nobody stays signed in here. With "local" the cookies are already gone.
  if (all) await supabase.auth.signOut({ scope: "local" });
  return json({
    ok: false,
    warning: all
      ? "You're signed out here, but your other devices couldn't be signed out. Sign in and try it again."
      : "You're signed out here, but the session couldn't be ended for good. If someone else could have used this device, sign in again and choose “Sign out on all devices”.",
  });
}
