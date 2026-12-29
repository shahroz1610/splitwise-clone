"use client";

import { type Ref, useRef, useState } from "react";
import { describeSplit, usableDefault } from "@/lib/default-split";
import { ApiError } from "@/lib/request";
import { computeSplits } from "@/lib/splits";
import type { DefaultSplit } from "@/lib/types";
import { draftEntries, draftSplit, equalDraft, SplitEditor } from "./SplitEditor";
import { useGroup, usePeople } from "./store";
import { Button, Card, closeEditor, ErrorText, SectionTitle } from "./ui";

export function DefaultSplitCard() {
  const { state, api, reload, member, activeMembers } = useGroup();
  const current = state!.default_split;
  const [editing, setEditing] = useState(false);
  /** The one that's being replaced: as it was when they started to change it, or as the server said it is by now. And what the card showed then. */
  const [seen, setSeen] = useState({ split: current, shown: current });
  const [failed, setFailed] = useState<{ message: string; isRefusal: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const changeButton = useRef<HTMLButtonElement>(null);
  /** The editor, or the buttons while it's closed. */
  const controls = useRef<HTMLElement>(null);
  /** What the server said it is by now isn't what's on the card, because it was changed once more. Then there's nothing to "clear again". */
  const isOver = !editing && failed?.isRefusal && seen.shown !== current && JSON.stringify(seen.split) !== JSON.stringify(current);
  const error = failed && !isOver ? failed.message : null;
  const usable = usableDefault(current, activeMembers);
  // Someone without any history can be deleted altogether, and then has no name any more.
  const gone = current?.entries.filter((e) => !activeMembers.some((m) => m.id === e.member_id)).map((e) => member(e.member_id)?.name ?? "someone");

  const close = (saved = controls.current) =>
    closeEditor(
      saved,
      () => setEditing(false),
      () => changeButton.current,
    );

  async function save(split: { split_type: string; entries: { member_id: string; value: number }[] } | null, replaces: DefaultSplit | null) {
    const used = controls.current;
    setBusy(true);
    setFailed(null);
    try {
      await api("PATCH", "/settings", { default_split: split, seen: replaces });
      close(used);
    } catch (err) {
      const isRefusal = err instanceof ApiError && err.details.code === "changed_since";
      if (isRefusal) {
        setSeen({ split: err.details.seen as DefaultSplit | null, shown: current });
        await reload();
      }
      setFailed({ message: err instanceof Error ? err.message : "Could not save.", isRefusal });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="@container space-y-3 p-4">
      <div>
        <SectionTitle>Default split</SectionTitle>
        <p className="mt-0.5 text-small text-muted">How new expenses start out. You can still change it on each one, and existing expenses stay as they are.</p>
      </div>
      {!editing && <p>{current ? capitalise(describeSplit(current, (id) => member(id)?.name ?? "Someone who was deleted")) : "Equally between everyone"}</p>}
      {current && !usable && (
        <ErrorText>
          Not in use, because {gone!.join(" and ")} {gone!.length === 1 ? "is" : "are"} no longer in the group. New expenses start out split equally between everyone until you
          change or clear it.
        </ErrorText>
      )}
      {editing ? (
        <Editor
          ref={controls}
          busy={busy}
          error={error}
          onSave={(split) => save(split, seen.split)}
          onCancel={() => {
            setFailed(null);
            close();
          }}
        />
      ) : (
        <>
          <ErrorText>{error}</ErrorText>
          <div ref={controls as Ref<HTMLDivElement>} className="flex gap-2">
            <Button
              ref={changeButton}
              size="sm"
              onClick={() => {
                setFailed(null);
                setSeen({ split: current, shown: current });
                setEditing(true);
              }}
            >
              {current ? "Change" : "Set a default"}
            </Button>
            {current && (
              // What's on the card is what goes, unless the server just said that it's another one by now.
              <Button size="sm" variant="ghost" onClick={() => save(null, seen.shown === current ? seen.split : current)} disabled={busy}>
                Clear
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

function Editor({
  ref,
  busy,
  error: refused,
  onSave,
  onCancel,
}: {
  ref: Ref<HTMLElement>;
  busy: boolean;
  error: string | null;
  onSave: (split: { split_type: string; entries: { member_id: string; value: number }[] }) => void;
  onCancel: () => void;
}) {
  const { state } = useGroup();
  const people = usePeople();
  const [draft, setDraft] = useState(() => {
    const current = state!.default_split;
    return current ? draftSplit(current.split_type, current.entries) : equalDraft(people);
  });
  const [problem, setProblem] = useState<string | null>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const entries = draftEntries(draft, people);
    const result = computeSplits(10_000, draft.type, entries);
    setProblem(result.ok ? null : result.error);
    if (result.ok) onSave({ split_type: draft.type, entries });
  }

  return (
    <form ref={ref as Ref<HTMLFormElement>} onSubmit={submit} className="space-y-4">
      <SplitEditor people={people} draft={draft} onChange={setDraft} />
      <p className="text-small text-muted">People who join later aren&apos;t included until you add them here.</p>
      <ErrorText>{problem ?? refused}</ErrorText>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={busy}>
          Save default
        </Button>
      </div>
    </form>
  );
}

const capitalise = (s: string) => s[0].toUpperCase() + s.slice(1);
