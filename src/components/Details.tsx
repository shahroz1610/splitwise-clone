"use client";

import { Pencil, Trash2 } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { useGroup } from "./store";
import { Button, cx, ErrorText, Money } from "./ui";

// What the details of an expense and of a payment have in common.

export const DELETED = "This was deleted in the meantime.";

const RESTORE = "You can restore it under Group, in Deleted items.";

/** What to say once something is deleted. */
export const SAID_DELETED = `Deleted. ${RESTORE}`;

/** How many characters of an amount fit into the narrowest dialog in full size. */
const FITTING = 13;

/** The amount that matters most in a dialog. */
export function LeadAmount({ cents, className }: { cents: number; className?: string }) {
  const { length } = useGroup().fmt(cents);
  return (
    <p className={cx("text-lead", className)} style={length > FITTING ? { fontSize: `calc(var(--lead-size) * ${FITTING / length})` } : undefined}>
      <Money cents={cents} />
    </p>
  );
}

/** A part of a dialog with a line above it, from one side to the other. */
export function Section({
  title,
  className,
  children,
  ...props
}: { title: string; className?: string; children: ReactNode } & Pick<ComponentProps<"section">, "ref" | "tabIndex">) {
  return (
    <section {...props} aria-label={title} className={cx("-mx-5 mt-5 border-t-2 border-rule px-5 pt-5 outline-none", className)}>
      <h3 className="text-section">{title}</h3>
      {children}
    </section>
  );
}

/** Edit and Delete at the bottom of the details, and the question before deleting. `remove` closes them if it worked. */
export function DetailButtons({
  question,
  deleted,
  onEdit,
  cannotEdit,
  remove,
}: {
  question: string;
  /** Someone else was faster. */
  deleted: boolean;
  onEdit: () => void;
  cannotEdit?: boolean;
  remove: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const ask = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    // The button that was pressed is gone.
    if (confirming) keep.current?.focus();
    else if (asked.current) ask.current?.focus();
    asked.current = confirming;
  }, [confirming]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await remove();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete.");
      setBusy(false);
    }
  }

  if (confirming && !deleted) {
    return (
      <>
        <ErrorText>{error}</ErrorText>
        <p className="py-1">
          {question} {RESTORE}
        </p>
        <Button
          key="keep"
          ref={keep}
          onClick={() => {
            setConfirming(false);
            setError(null);
          }}
          disabled={busy}
        >
          Keep
        </Button>
        <Button key="confirm" variant="primary" onClick={confirm} disabled={busy}>
          Delete
        </Button>
      </>
    );
  }
  return (
    <>
      <Button key="delete" ref={ask} onClick={() => setConfirming(true)} disabled={deleted}>
        <Trash2 size={18} aria-hidden /> Delete
      </Button>
      <Button key="edit" variant="primary" onClick={onEdit} disabled={deleted || cannotEdit}>
        <Pencil size={18} aria-hidden /> Edit
      </Button>
    </>
  );
}
