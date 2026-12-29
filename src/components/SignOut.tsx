"use client";

import { LogOut } from "lucide-react";
import { useState } from "react";
import { currentSubscription, inTime } from "@/lib/browser-push";
import { isInstalled } from "@/lib/device";
import { countWaiting, dropEverything, forgetSession } from "@/lib/kept";
import { dropAllDrafts } from "@/lib/payment-draft";
import { NoAnswer, request, stopRequests, timeLimit } from "@/lib/request";
import type { Member } from "@/lib/types";
import { Avatar, FailedAlert, Menu } from "./ui";

// Without a connection. The other two reasons for the first one come from the server.
const NOT_ENDED =
  "You're signed out here, but without a connection the session couldn't be ended for good. If someone else could have used this device, sign in again and choose “Sign out on all devices”.";
const NOT_ELSEWHERE = "You're signed out here, but without a connection your other devices couldn't be signed out. Sign in and try it again.";
const NOT_CLEARED = "You're signed out, but what was kept on this device for offline use couldn't be deleted. Clear this site's data in the settings of your browser or phone.";

/**
 * Sign out here, or with `everywhere` on all of the account's devices, then load the group list from scratch (or the same page, with `stay`) so nothing from this account
 * stays in memory. It works without a connection too: then the browser forgets the sign-in, and everything that was kept here for this `account` goes
 * either way. Render `signOutError` anywhere: it shows above the page if signing out didn't work. `mayLeave` asks before something open is lost.
 */
export function useSignOut(account: string | undefined, { stay = false, mayLeave }: { stay?: boolean; mayLeave?: () => boolean } = {}) {
  const [failed, setFailed] = useState(false);

  async function leave(everywhere: boolean) {
    setFailed(false);
    if (mayLeave && !mayLeave()) return;
    // Not what others have waiting here: that stays, and the sign-in screen says so.
    const waiting = account === undefined ? 0 : await countWaiting(account);
    const lost =
      waiting === null
        ? "This device doesn't say whether expenses are still waiting to be sent. If there are any, they're lost when you sign out."
        : waiting === 1
          ? "An expense on this device hasn't been sent yet. If you sign out, it's lost."
          : `${waiting} expenses on this device haven't been sent yet. If you sign out, they're lost.`;
    if (waiting !== 0 && !window.confirm(`${lost} Sign out anyway?`)) return;
    // The next person on this device mustn't get this account's notifications.
    const subscription = await inTime(currentSubscription());
    let warning: string | undefined;
    try {
      ({ warning } = await request<{ warning?: string }>("POST", "/auth/signout", { endpoint: subscription?.endpoint, everywhere }, timeLimit(10_000)));
    } catch (err) {
      if (!(err instanceof NoAnswer) || !forgetSession()) {
        setFailed(true);
        return;
      }
      warning = everywhere ? NOT_ELSEWHERE : NOT_ENDED;
    }
    stopRequests();
    dropAllDrafts();
    if (!(await dropEverything(account)) && isInstalled()) warning ??= NOT_CLEARED;
    if (subscription) await inTime(subscription.unsubscribe());
    // An answer may have come in since, here or in another tab, and brought the sign-in back.
    forgetSession();
    const path = stay ? window.location.pathname : "/";
    // The sign-in screen shows it, as after a sign-in that failed.
    if (warning) window.location.assign(`${path}?auth_error=${encodeURIComponent(warning)}`);
    else if (path === window.location.pathname) window.location.reload();
    // A full page load on purpose: client-side navigation would keep this account's pages in memory.
    else window.location.assign(path);
  }

  const signOutError = (
    <FailedAlert message={failed ? "Couldn't sign out, so you're still signed in. Check your connection and try again." : null} onClose={() => setFailed(false)} />
  );

  return { signOut: () => leave(false), signOutEverywhere: () => leave(true), signOutError };
}

/** The button for the account, with what there is to do with it. In a group it shows them the way they are there, with `named` also by name. */
export function AccountMenu({
  viewer,
  member,
  named,
  mayLeave,
}: {
  viewer: { email: string; account: string; name?: string; avatar_url?: string | null };
  member?: Member | null;
  named?: boolean;
  mayLeave?: () => boolean;
}) {
  const { signOut, signOutError } = useSignOut(viewer.account, { mayLeave });
  const person = member ?? { name: viewer.name ?? viewer.email, avatar_url: viewer.avatar_url };
  return (
    <>
      <Menu
        label={named ? `Account: ${person.name}` : "Account"}
        trigger={
          <>
            <Avatar member={person} size={32} />
            {named && <span className="min-w-0 flex-1 truncate text-left text-sm font-semibold">{person.name}</span>}
          </>
        }
        header={<span className="break-words">{viewer.email}</span>}
        items={[{ label: "Sign out", icon: LogOut, onSelect: signOut }]}
        side={named ? "top" : "bottom"}
        align={named ? "start" : "end"}
        className={named ? "w-full gap-2.5 px-2 hover:bg-subtle" : undefined}
      />
      {signOutError}
    </>
  );
}
