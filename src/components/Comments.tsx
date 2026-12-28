"use client";

import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, NoAnswer, request, useLatest } from "@/lib/request";
import type { Comment } from "@/lib/types";
import { useGroup } from "./store";
import { Avatar, Button, cx, ErrorText, inputClass, TimeAgo } from "./ui";

/** What people said about an expense, and a box to add to it. */
export function Comments({ expenseId }: { expenseId: string }) {
  const { groupId, state, api } = useGroup();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const path = `/expenses/${expenseId}/comments`;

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

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      await api("POST", path, { body: draft });
      await load();
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the comment.");
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="mt-5 border-t border-border pt-4" aria-label="Comments">
      <h3 className="text-[13px] font-medium text-muted">Comments</h3>
      {comments && comments.length > 0 && (
        <ul className="mt-3 space-y-4">
          {comments.map((c) => (
            <CommentRow key={c.id} comment={c} path={path} />
          ))}
        </ul>
      )}
      {loadError && (
        <div className="mt-3 space-y-2">
          <ErrorText>{loadError}</ErrorText>
          <Button size="sm" onClick={load}>
            Try again
          </Button>
        </div>
      )}
      <form onSubmit={send} className="mt-3 space-y-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          readOnly={sending}
          rows={2}
          maxLength={1000}
          aria-label="Add a comment"
          placeholder="Add a comment"
          className={cx(inputClass, "h-auto py-2 md:h-auto")}
        />
        <ErrorText>{error}</ErrorText>
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={sending || !draft.trim()}>
            {sending ? "Sending…" : "Send"}
          </Button>
        </div>
      </form>
    </section>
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
    <li className="flex items-start gap-2.5 text-sm">
      <Avatar member={member(c.member_id)} size={28} />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">
          <b className="font-medium text-fg">{mine ? "You" : (member(c.member_id)?.name ?? "?")}</b> · <TimeAgo iso={c.created_at} />
        </p>
        <p className="mt-0.5 break-words whitespace-pre-wrap">{c.body}</p>
        {confirming && (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <span className="basis-full text-xs text-muted">Delete this comment for good?</span>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
              Keep
            </Button>
            <Button size="sm" variant="danger" onClick={remove} disabled={busy}>
              Delete comment
            </Button>
          </div>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
      {mine && !confirming && (
        <button type="button" onClick={() => setConfirming(true)} className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-danger" aria-label="Delete your comment">
          <Trash2 size={15} />
        </button>
      )}
    </li>
  );
}
