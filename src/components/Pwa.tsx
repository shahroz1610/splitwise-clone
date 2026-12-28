"use client";

import { Share, X } from "lucide-react";
import { useEffect, useState } from "react";
import { isInstalled, isIos } from "@/lib/device";
import { onNews } from "@/lib/kept";
import { leaveFor, reloadPage } from "@/lib/leave";
import { stopRequests } from "@/lib/request";

const DISMISS_KEY = "splitwisely-install-dismissed";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
  return null;
}

/** Whether something was typed here that isn't saved yet, or a dialog with a form is open: not all of those are only about typing. */
function hasUnsaved(typed: Set<HTMLInputElement | HTMLTextAreaElement>) {
  // Next.js keeps pages someone left in the document, hidden.
  const visible = (el: Element) => el.isConnected && el.getClientRects().length > 0;
  return [...typed].some((el) => el.form && visible(el) && el.value.trim()) || [...document.querySelectorAll("[role=dialog] form[id], [role=dialog] fieldset")].some(visible);
}

/**
 * Open what a notification is about, for public/sw.js, which can't know whether that would lose something. If it would, ask first. This
 * works in an installed app too, which has only one window.
 */
export function OpenFromNotification() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const typed = new Set<HTMLInputElement | HTMLTextAreaElement>();
    const onInput = ({ target }: Event) => {
      if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== "file")) typed.add(target);
    };
    const onMessage = async ({ data, ports }: MessageEvent) => {
      if (typeof data?.open !== "string") return;
      const takes = !document.hidden || data.focused === true;
      ports[0]?.postMessage(takes);
      if (!takes) return;
      // It can only ask once it's shown.
      if (document.hidden) await new Promise((resolve) => document.addEventListener("visibilitychange", resolve, { once: true }));
      if (hasUnsaved(typed) && !window.confirm("Open what the notification is about? What you haven't saved here will be lost.")) return;
      leaveFor(data.open);
    };
    document.addEventListener("input", onInput);
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      document.removeEventListener("input", onInput);
      navigator.serviceWorker.removeEventListener("message", onMessage);
    };
  }, []);
  return null;
}

/**
 * Browsers can freeze a page on the way out and show it again, data included, when someone presses Back, even
 * after signing out. Hide pages as they leave, and load them again if they come back that way.
 */
export function ReloadOnRestore() {
  useEffect(() => {
    const onHide = (e: PageTransitionEvent) => {
      if (e.persisted) document.documentElement.hidden = true;
    };
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);
  return null;
}

/** Someone signed out in another tab or window. Without a connection this one wouldn't find out by itself, and would go on showing their groups. */
export function ReloadOnSignOut() {
  useEffect(
    () =>
      onNews("signed out", () => {
        // Picking works without an account.
        if (window.location.pathname === "/pick") return;
        stopRequests();
        reloadPage();
      }),
    [],
  );
  return null;
}

export function InstallPrompt({ className }: { className?: string }) {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [iosHint, setIosHint] = useState(false);

  useEffect(() => {
    if (localStorage.getItem(DISMISS_KEY)) return;
    if (isInstalled()) return;

    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);

    const safari = /safari/i.test(navigator.userAgent) && !/crios|fxios|edgios/i.test(navigator.userAgent);
    // Depends on the browser, so it can only be decided after mounting.
    if (isIos() && safari) setIosHint(true);

    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  if (!deferred && !iosHint) return null;

  function dismiss() {
    localStorage.setItem(DISMISS_KEY, "1");
    setDeferred(null);
    setIosHint(false);
  }

  async function install() {
    if (!deferred) return;
    await deferred.prompt();
    const choice = await deferred.userChoice;
    if (choice.outcome === "accepted") setDeferred(null);
  }

  return (
    <div className={className}>
      <div className="flex items-start gap-3 rounded-xl border border-border bg-surface p-3 shadow-sm">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Install Splitwisely</p>
          <p className="mt-0.5 text-xs text-muted">{deferred ? "Add it to your home screen and open it like an app." : "Tap Share, then Add to Home Screen."}</p>
        </div>
        {deferred ? (
          <button type="button" onClick={install} className="h-10 shrink-0 rounded-lg bg-accent px-3 text-sm font-medium text-accent-fg">
            Install
          </button>
        ) : (
          <Share size={16} className="mt-1 shrink-0 text-muted" aria-hidden />
        )}
        <button
          type="button"
          onClick={dismiss}
          className="-mr-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-subtle"
          aria-label="Dismiss install prompt"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
