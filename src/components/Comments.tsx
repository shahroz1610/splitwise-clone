"use client";

import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, NoAnswer, request, useLatest } from "@/lib/request";
import type { Comment } from "@/lib/types";
import { Section } from "./Details";
import { useCloseGuard, useGroup } from "./store";
import { Avatar, Button, cx, ErrorText, IconButton, inputClass, Skeleton, TimeAgo } from "./ui";

/** What people said about an expense, and a box to add to it. */
export function Comments({ expenseId }: { expenseId: string }) {
  const { groupId, state, api } = useGroup();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** It was sent, and is only not in the list yet. */
  const [sent, setSent] = useState(false);
  const path = `/expenses/${expenseId}/comments`;
  /** How many the group had when it was loaded. */
  const expected = state!.comment_counts[expenseId] ?? 0;

  const start = useLatest();
  const load = useCallback(async () => {
    const isLatest = start();
    try {
      // Not `api`: it loads the group again when something is gone, which would bring us back here.
      const list = await request<Comment[]>("GET", `/api/groups/${groupId}${path}`);
      if (!isLatest()) return;
      setComments(list);
      setLoadError(null);
    } catch (err) {
      if (!isLatest()) return;
      const gone = err instanceof ApiError && err.status === 404;
      setLoadError(gone ? "This was deleted in the meantime." : `Couldn't load the comments.${err instanceof NoAnswer ? " There's no connection." : ""}`);
    }
  }, [groupId, path, start]);

  // Whenever the group is loaded again, there may be new ones.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is what says so
  useEffect(() => {
    load();
  }, [load, state]);

  useCloseGuard(() => {
    if (sent || !draft.trim()) return null;
    return sending ? "Your comment is still being sent. Close this anyway? If that fails, it will be lost." : "Close this without sending? Your comment will be lost.";
  });

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      await api("POST", path, { body: draft });
      setSent(true);
      await load();
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the comment.");
    } finally {
      setSending(false);
      setSent(false);
    }
  }

  return (
    <Section title="Comments">
      {!comments && !loadError && expected > 0 && (
        <div role="status" aria-label="Loading" className="mt-3 space-y-4">
          {Array.from({ length: Math.min(expected, 3) }, (_, i) => i).map((i) => (
            <div key={i} className="flex gap-3">
              <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-4 w-3/4" />
              </div>
            </div>
          ))}
        </div>
      )}
      {comments && comments.length > 0 && (
        <ul className="mt-3 space-y-4">
          {comments.map((c) => (
            <CommentRow key={c.id} comment={c} path={path} />
          ))}
        </ul>
      )}
      {loadError && (
        <div className="mt-3 space-y-3">
          <ErrorText>{loadError}</ErrorText>
          <Button onClick={load}>Try again</Button>
        </div>
      )}
      <form onSubmit={send} className="mt-4 space-y-3">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          readOnly={sending}
          rows={2}
          maxLength={1000}
          aria-label="Add a comment"
          placeholder="Add a comment"
          className={cx(inputClass, "block h-auto min-h-19 py-2.5")}
        />
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end">
          <Button type="submit" disabled={sending || !draft.trim()}>
            {sending ? "Sending…" : "Send"}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function CommentRow({ comment: c, path }: { comment: Comment; path: string }) {
  const { member, meId, api } = useGroup();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = c.member_id === meId;

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api("DELETE", `${path}/${c.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the comment.");
      setBusy(false);
    }
  }

  return (
    <li className="flex items-start gap-3">
      <Avatar member={member(c.member_id)} size={32} />
      <div className="min-w-0 flex-1">
        <p className="text-small text-muted">
          <b className="font-semibold text-fg">{mine ? "You" : (member(c.member_id)?.name ?? "?")}</b> · <TimeAgo iso={c.created_at} />
        </p>
        <p className="mt-0.5 break-words whitespace-pre-wrap">{c.body}</p>
        {confirming && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="basis-full">Delete this comment for good?</span>
            <Button size="sm" onClick={() => setConfirming(false)} disabled={busy}>
              Keep
            </Button>
            <Button size="sm" variant="primary" onClick={remove} disabled={busy}>
              Delete comment
            </Button>
          </div>
        )}
        {error && (
          <div className="mt-2">
            <ErrorText>{error}</ErrorText>
          </div>
        )}
      </div>
      {mine && !confirming && (
        // The room around the icon is for fingers.
        <IconButton label="Delete your comment" onClick={() => setConfirming(true)} className="-mt-2 -mr-3 lg:-mr-2.5">
          <Trash2 size={18} />
        </IconButton>
      )}
    </li>
  );
}
