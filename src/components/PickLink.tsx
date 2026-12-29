"use client";

import { Copy, Link as LinkIcon, Share2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { joinNames } from "@/lib/names";
import { ApiError, request, useLatest } from "@/lib/request";
import type { Bill, Expense, PickLink as Link } from "@/lib/types";
import { useGroup } from "./store";
import { Button, ErrorText, formatDate, Input, isoDate } from "./ui";

/** For an expense that's split by item: a link where people can pick what they had without an account, what they picked, and a way to use that. */
export function PickLink({ expense, bill, onOutdated }: { expense: Expense; bill: Bill; onOutdated: () => void }) {
  const { groupId, state, reload, api, dialogId, changeDialog } = useGroup();
  const [link, setLink] = useState<Link | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [using, setUsing] = useState(false);
  /** Why the picks couldn't be used, until the next try. Not in `error`, because loading the link again clears that. */
  const [notUsed, setNotUsed] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"replace" | "remove" | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const path = `/expenses/${expense.id}/link`;

  const start = useLatest();
  /** Returns what it loaded, or undefined if that failed. */
  const load = useCallback(async () => {
    const isLatest = start();
    try {
      // Not `api`, for the same reason as with comments.
      const loaded = await request<{ link: Link | null }>("GET", `/api/groups/${groupId}${path}`);
      if (isLatest()) {
        setLink(loaded.link);
        setError(null);
      }
      return loaded.link;
    } catch (err) {
      if (!isLatest()) return;
      setError(err instanceof ApiError && err.status === 404 ? "This was deleted in the meantime." : "Couldn't load the link for picking.");
    }
  }, [groupId, path, start]);

  // Whenever the group is loaded again, there may be new picks.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is what says so
  useEffect(() => {
    load();
  }, [load, state]);

  async function change(method: "POST" | "DELETE", body?: { replace: boolean }) {
    setBusy(true);
    setError(null);
    try {
      const answer = await api<{ link?: Link }>(method, path, body);
      // Drop any load still under way: it may have read the old one.
      start();
      setLink(answer.link ?? null);
      setConfirming(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  /** The picks as they are now, once everyone in them is in the group as it's loaded here. Otherwise the form couldn't show who they are. */
  async function loadWithPeople() {
    let group = state;
    // More than once because yet another person may have come, or another refresh of the group.
    for (let n = 0; n < 3; n++) {
      const now = await load();
      if (!now) return;
      const there = new Set(group?.members.filter((m) => !m.archived).map((m) => m.id));
      if (Object.keys(now.picks).every((id) => there.has(id))) return now;
      group = (await reload()) ?? group;
    }
    setNotUsed("Couldn't load everyone who picked. Try again.");
  }

  async function use() {
    setUsing(true);
    setNotUsed(null);
    const now = await loadWithPeople();
    setUsing(false);
    if (!now) return;
    if (now.updated_at !== expense.updated_at) return onOutdated();
    const items = bill.items.map((i) => ({ ...i, member_ids: Object.keys(now.picks).filter((id) => now.picks[id].includes(i.id!)) }));
    // Not if these details were closed in the meantime.
    changeDialog(dialogId, { kind: "expense", expense, bill: { ...bill, items }, picks: { version: now.picks_version, updated_at: now.updated_at } });
  }

  const url = link ? `${window.location.origin}/pick#${link.token}` : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
    } catch {
      // No clipboard access (e.g. plain http): leave the link selected so it can be copied by hand.
      input.current?.select();
    }
  }

  async function share() {
    try {
      await navigator.share({ title: "Pick what you had", url });
    } catch (err) {
      // Closing the list of apps isn't a problem.
      if (!(err instanceof DOMException && err.name === "AbortError")) await copy();
    }
  }

  const section = "-mx-5 mt-5 space-y-3 border-t-2 border-rule px-5 pt-5";
  if (link === undefined)
    return error ? (
      <div className={section}>
        <ErrorText>{error}</ErrorText>
      </div>
    ) : null;

  if (link === null) {
    return (
      <div className={section}>
        <Button onClick={() => change("POST")} disabled={busy || using} className="w-full">
          <LinkIcon size={18} aria-hidden /> Let people pick what they had
        </Button>
        <p className="text-small text-muted">
          Makes a link that works without an account for 14 days. Whoever has it sees this bill, the group&apos;s name, who&apos;s in the group and who picked what, and can pick
          for anyone. Nothing changes until you use that.
        </p>
        <ErrorText>{error}</ErrorText>
      </div>
    );
  }

  const picked = state!.members.filter((m) => link.picks[m.id]);
  const taken = new Set(Object.values(link.picks).flat());
  const free = bill.items.filter((i) => !taken.has(i.id!));
  const until = formatDate(isoDate(new Date(link.expires_at)));
  return (
    <div className={section}>
      <div>
        <h3 className="text-section">Link to pick items</h3>
        <p className="mt-1 text-small text-muted">
          {link.expired
            ? `It stopped working on ${until}. What was picked can still be used.`
            : `Works without an account until ${until}. Whoever has it sees this bill, the group's name, who's in the group and who picked what.`}
        </p>
      </div>
      {!link.expired && (
        <div className="flex flex-wrap gap-2 @md:flex-nowrap">
          <Input ref={input} readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Link to pick items" className="text-muted" />
          {"share" in navigator && (
            <Button className="flex-1 @md:flex-none" onClick={share}>
              <Share2 size={18} aria-hidden /> Share
            </Button>
          )}
          <Button className="flex-1 @md:flex-none" onClick={copy}>
            <Copy size={18} aria-hidden /> {copied === url ? "Copied" : "Copy"}
          </Button>
        </div>
      )}
      <div className="space-y-1">
        <p>{picked.length ? `${joinNames(picked.map((m) => m.name))} ${picked.length === 1 ? "has" : "have"} picked.` : "Nobody has picked yet."}</p>
        {picked.length > 0 && <p className="break-words text-muted">{free.length ? `Nobody picked ${joinNames(free.map((i) => i.name))}.` : "Every item was picked."}</p>}
        <p className="text-small text-muted">Only people in the group can be chosen. Add anyone who&apos;s missing under People in Balances first.</p>
      </div>
      <ErrorText>{error ?? notUsed}</ErrorText>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-full">
            {confirming === "replace" ? "The current link will stop working. Picks are kept." : `The link will stop working${picked.length ? ", and the picks go too" : ""}.`}
          </span>
          <Button onClick={() => setConfirming(null)}>Keep</Button>
          <Button variant="primary" onClick={() => (confirming === "replace" ? change("POST", { replace: true }) : change("DELETE"))} disabled={busy || using}>
            {confirming === "replace" ? "Replace" : "Turn off"}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button className="w-full @md:w-auto" onClick={use} disabled={busy || using || picked.length === 0}>
            {using ? "Loading the picks…" : "Use these picks"}
          </Button>
          <Button variant="ghost" className="flex-1 @md:flex-none" onClick={() => (link.expired ? change("POST") : setConfirming("replace"))} disabled={busy || using}>
            {link.expired ? "Make a new link" : "Replace link"}
          </Button>
          <Button variant="ghost" className="flex-1 @md:flex-none" onClick={() => setConfirming("remove")} disabled={busy || using}>
            Turn off
          </Button>
        </div>
      )}
    </div>
  );
}
