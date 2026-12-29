"use client";

import { useEffect, useState } from "react";
import { currentSubscription, loadPushStatus, type PushStatus, setHideDetails, turnOff, turnOn } from "@/lib/browser-push";
import { isInstalled, isIos } from "@/lib/device";
import { useGroup } from "./store";
import { Card, CardRule, ErrorText, Notice, Row, Toggle } from "./ui";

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
    <Card>
      <Row
        className="py-4"
        title="Notifications on this device"
        detail="When someone adds or changes something you're part of, in any of your groups, or reminds you."
        end={
          status && (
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
          )
        }
      />
      {!supported && (
        <Notice className="mx-4 mb-4">
          {isIos() && !isInstalled()
            ? "On an iPhone or iPad this only works in the installed app: tap Share, then Add to Home Screen, open Splitwisely from there and turn them on here."
            : "This browser doesn't support notifications."}
        </Notice>
      )}
      {error && (
        <div className="px-4 pb-4">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {status?.on && (
        <>
          <CardRule />
          <Row
            className="py-4"
            title="Hide details"
            detail="Only say that something changed, not what, who or how much. For when others can see your lock screen."
            end={
              <Toggle
                checked={status.hide_details}
                label="Hide details"
                onChange={(hide) =>
                  change(async () => {
                    await setHideDetails(hide);
                    setStatus({ ...status, hide_details: hide });
                  })
                }
              />
            }
          />
        </>
      )}
      <CardRule />
      <Row
        className="py-4"
        title="Notifications about this group"
        detail="On all your devices where they're on."
        end={<Toggle checked={notifications} label="Notifications about this group" onChange={(on) => change(() => api("PATCH", "/notifications", { on }))} />}
      />
    </Card>
  );
}
