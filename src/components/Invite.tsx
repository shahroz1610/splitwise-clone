"use client";

import { Copy, RefreshCw, Share2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { request, useLatest } from "@/lib/request";
import { usePlaces } from "./places";
import { useGroup } from "./store";
import { Button, Card, closeEditor, ErrorText, Input, SectionTitle } from "./ui";

export function InviteCard() {
  const { groupId, api, state, isAlone, say } = useGroup();
  const { go } = usePlaces();
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const question = useRef<HTMLDivElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const link = code ? `${window.location.origin}/join/${code}` : "";

  const start = useLatest();

  const load = useCallback(async () => {
    const isLatest = start();
    try {
      // Not `api`, for the same reason as with comments.
      const { invite_code } = await request<{ invite_code: string }>("GET", `/api/groups/${groupId}/invite`);
      if (!isLatest()) return;
      setCode(invite_code);
      setError(null);
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : "Could not load the invite link.");
    }
  }, [groupId, start]);

  // Whenever the group is loaded again, someone else may have replaced the link.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is what says so
  useEffect(() => {
    load();
  }, [load, state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(code);
    } catch {
      // No clipboard access (e.g. plain http): leave the link selected so it can be copied by hand.
      input.current?.select();
    }
  }

  async function share() {
    try {
      await navigator.share({ title: `Join “${state!.settings.group_name}” on Splitwisely`, url: link });
    } catch (err) {
      // Closing the list of apps isn't a problem.
      if (!(err instanceof DOMException && err.name === "AbortError")) await copy();
    }
  }

  const stopAsking = (editor = question.current) =>
    closeEditor(
      editor,
      () => setConfirming(false),
      () => replaceButton.current,
    );

  async function regenerate() {
    const asked = question.current;
    setBusy(true);
    setError(null);
    try {
      const { invite_code } = await api<{ invite_code: string }>("POST", "/invite");
      // Drop any load still under way: it may have read the old code.
      start();
      setCode(invite_code);
      stopAsking(asked);
      say("The old link stopped working");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not replace the link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-4 lg:p-5">
      <SectionTitle as="h3">Invite link</SectionTitle>
      <p className="mt-0.5 text-muted">Anyone with this link can join the group and see everything in it.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Input
          ref={input}
          readOnly
          value={link}
          placeholder="Loading…"
          onFocus={(e) => e.target.select()}
          aria-label="Invite link"
          className="min-w-0 basis-full text-ellipsis text-muted @lg:flex-1 @lg:basis-0"
        />
        {/* Without anyone else it's the main thing to do. */}
        <Button variant={isAlone && !confirming ? "primary" : "secondary"} className="flex-1 @lg:flex-none" onClick={copy} disabled={!code}>
          <Copy size={18} aria-hidden /> {code && copied === code ? "Copied" : "Copy"}
        </Button>
        {"share" in navigator && (
          <Button className="flex-1 @lg:flex-none" onClick={share} disabled={!code}>
            <Share2 size={18} aria-hidden /> Share
          </Button>
        )}
      </div>
      {error && (
        <div className="mt-3">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {confirming ? (
        <div ref={question} className="mt-3 flex flex-col gap-3 rounded-control bg-subtle p-3 @lg:flex-row @lg:items-center">
          <p id="replace-invite" className="flex-1 text-sm">
            The current link will stop working. Who joined with it stays in the group.
          </p>
          <div className="flex gap-2">
            <Button size="sm" className="flex-1" onClick={() => stopAsking()} autoFocus aria-describedby="replace-invite">
              Keep
            </Button>
            <Button size="sm" variant="primary" className="flex-1" onClick={regenerate} disabled={busy}>
              Replace
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
          <p className="flex-1 basis-52 text-small text-muted">
            For someone who won&apos;t sign in, add only their name under{" "}
            <button type="button" onClick={() => go("people")} className="font-semibold text-link underline underline-offset-2">
              People
            </button>
            .
          </p>
          <Button ref={replaceButton} size="sm" onClick={() => setConfirming(true)} disabled={!code}>
            <RefreshCw size={16} aria-hidden /> New link
          </Button>
        </div>
      )}
    </Card>
  );
}
