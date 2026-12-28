"use client";

import { useEffect, useState } from "react";
import { currentSubscription, loadPushStatus, type PushStatus, setHideDetails, turnOff, turnOn } from "@/lib/browser-push";
import { isInstalled, isIos } from "@/lib/device";
import { useGroup } from "./store";
import { Card, ErrorText, Toggle } from "./ui";

/** Once it's known who's signed in, give up a subscription that's someone else's, see loadPushStatus. */
export function usePushOwner(email: string | undefined) {
  useEffect(() => {
    if (!email) return;
    currentSubscription()
      .then((subscription) => subscription && loadPushStatus())
      .catch(() => {});
  }, [email]);
}

/** Notifications on this device and for this group. Nothing if the app isn't set up for them. */
export function NotificationsCard() {
  const { state, api } = useGroup();
  const { push, notifications } = state!.viewer;
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!push) return;
    // Depends on the browser, so it can only be decided after mounting. On an iPhone only the installed app has these.
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setSupported(false);
      return;
    }
    let open = true;
    loadPushStatus().then(
      (s) => open && setStatus(s),
      (err) => open && setError(err instanceof Error ? err.message : "Could not look up whether notifications are on."),
    );
    return () => {
      open = false;
    };
  }, [push]);

  if (!push) return null;

  async function change(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-center gap-4">
        <div className="flex-1">
          <p className="text-sm font-medium">Notifications on this device</p>
          <p className="text-xs text-muted">When someone adds or changes something you&apos;re part of, in any of your groups, or reminds you.</p>
        </div>
        {status && (
          <Toggle
            checked={status.on}
            label="Notifications on this device"
            onChange={(on) =>
              change(async () => {
                if (on) await turnOn(status.key!);
                else await turnOff();
                setStatus({ ...status, on, hide_details: false });
              })
            }
          />
        )}
      </div>
      {!supported && (
        <p className="rounded-lg bg-subtle px-3 py-2 text-sm">
          {isIos() && !isInstalled()
            ? "On an iPhone or iPad this only works in the installed app: tap Share, then Add to Home Screen, open Splitwisely from there and turn them on here."
            : "This browser doesn't support notifications."}
        </p>
      )}
      {status?.on && (
        <Row
          title="Hide details"
          text="Only say that something changed, not what, who or how much. For when others can see your lock screen."
          checked={status.hide_details}
          onChange={(hide) =>
            change(async () => {
              await setHideDetails(hide);
              setStatus({ ...status, hide_details: hide });
            })
          }
        />
      )}
      <Row
        title="Notifications about this group"
        text="On all your devices where they're on."
        checked={notifications}
        onChange={(on) => change(() => api("PATCH", "/notifications", { on }))}
      />
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

function Row({ title, text, checked, onChange }: { title: string; text: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center gap-4 border-t border-border pt-4">
      <div className="flex-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted">{text}</p>
      </div>
      <Toggle checked={checked} label={title} onChange={onChange} />
    </div>
  );
}
