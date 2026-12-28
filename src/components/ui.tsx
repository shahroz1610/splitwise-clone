"use client";

import { X } from "lucide-react";
import { type ComponentProps, createContext, type ReactNode, type Ref, type SelectHTMLAttributes, useContext, useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { isInstalled } from "@/lib/device";
import { NoAnswer } from "@/lib/request";
import type { Member } from "@/lib/types";

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

/**
 * Put `<Locked value>` around a form's fields while it's being saved, so nothing that's typed by then is dropped. Fields become read-only rather than
 * disabled, because that keeps the focus if it fails.
 */
export const Locked = createContext(false);
export const useLocked = () => useContext(Locked);

type Variant = "primary" | "secondary" | "ghost" | "danger";

type Size = "sm" | "md";

/** For links that look like a button. */
export function buttonClass(variant: Variant = "secondary", size: Size = "md") {
  return cx(
    "inline-flex touch-manipulation items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg",
    size === "sm" ? "h-10 px-3 text-[13px] md:h-8 md:px-2.5" : "h-11 px-3.5 text-base md:h-10 md:text-sm",
    variant === "primary" && "bg-accent text-accent-fg hover:opacity-90",
    variant === "secondary" && "border border-border bg-surface hover:bg-subtle",
    variant === "ghost" && "text-muted hover:bg-subtle hover:text-fg",
    variant === "danger" && "border border-border bg-surface text-danger hover:bg-subtle",
  );
}

export function Button({ variant, size, className, disabled, ...props }: ComponentProps<"button"> & { variant?: Variant; size?: Size }) {
  const locked = useLocked();
  return <button {...props} disabled={disabled || locked} className={cx(buttonClass(variant, size), className)} />;
}

export const inputClass =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-base outline-none transition-colors placeholder:text-muted focus:border-fg/40 focus:ring-2 focus:ring-fg/10 md:h-10 md:text-sm";

export function Input({ className, readOnly, ...props }: ComponentProps<"input">) {
  const locked = useLocked();
  return <input {...props} readOnly={readOnly || locked} className={cx(inputClass, className)} />;
}

export function Select({ className, children, disabled, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  const locked = useLocked();
  return (
    <select
      {...props}
      disabled={disabled || locked}
      className={cx(inputClass, "appearance-none bg-[length:16px] bg-[right_10px_center] bg-no-repeat pr-8", className)}
      style={{
        backgroundImage:
          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2371717a' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
      }}
    >
      {children}
    </select>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className="block space-y-1.5">
      <span className="text-[13px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("rounded-xl border border-border bg-surface", className)}>{children}</div>;
}

export function Avatar({ member, size = 32 }: { member?: (Pick<Member, "name"> & Partial<Pick<Member, "color" | "avatar_url">>) | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (member?.avatar_url && !broken) {
    return (
      // biome-ignore lint/performance/noImgElement: a tiny Google profile picture, already sized and served by Google
      <img
        src={member.avatar_url}
        alt=""
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  const name = member?.name ?? "?";
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.38, background: member?.color ?? "#a1a1aa" }}
      aria-hidden
    >
      {initials}
    </span>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal aria-label={title}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the Close button, which is next to it */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog, see above */}
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div
        className={cx("relative flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-border bg-surface shadow-xl sm:rounded-2xl", wide ? "sm:max-w-xl" : "sm:max-w-md")}
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border sm:hidden" aria-hidden />
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <h2 className="text-base font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="-mr-2 flex h-11 w-11 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex flex-col gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:pb-3 [&>button]:w-full sm:[&>button]:w-auto">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Whether this is still on screen, for going to another page once an answer is there. Next keeps pages someone left mounted, and
 * only runs the clean-up of their effects.
 */
export function useOnScreen() {
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);
  return onScreen;
}

/**
 * Close an editor that's part of a page, and put the keyboard at `next`, because the button it was on goes away. A slow save can
 * finish long after someone moved on: then the focus stays where they are, and an editor opened since stays open.
 */
export function closeEditor(editor: HTMLElement | null, close: () => void, next: () => HTMLElement | null) {
  if (!editor?.isConnected) return;
  const focused = document.activeElement;
  const movedOn = focused && focused !== document.body && !editor.contains(focused);
  flushSync(close);
  if (!movedOn) next()?.focus();
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cx("relative h-6 w-11 shrink-0 rounded-full transition-colors", checked ? "bg-owed" : "bg-border")}
    >
      <span className={cx("absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform", checked && "translate-x-5")} />
    </button>
  );
}

/** A choice between a few things, all of them visible. */
export function Segmented({ options, value, onChange }: { options: { id: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  const locked = useLocked();
  return (
    <div className="inline-flex shrink-0 rounded-lg bg-subtle p-1 text-[13px]">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          disabled={locked}
          onClick={() => onChange(o.id)}
          aria-pressed={value === o.id}
          className={cx("min-h-9 rounded-md px-3 py-1.5 font-medium whitespace-nowrap transition-colors", value === o.id ? "bg-surface shadow-sm" : "text-muted hover:text-fg")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="mb-3 rounded-full bg-subtle p-3 text-muted">{icon}</div>
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1 max-w-sm text-sm text-muted">{children}</div>}
    </div>
  );
}

/** Full-screen spinner. */
export function Loading() {
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-border border-t-fg" role="status" aria-label="Loading" />
    </div>
  );
}

/** Full-screen error with a way to retry. `notKept` is for the installed app without a connection, which shows a copy if it has one. */
export function LoadFailed({ title, message, notKept, onRetry, children }: { title: string; message: string; notKept?: string; onRetry: () => void; children?: ReactNode }) {
  const offline = notKept !== undefined && message === new NoAnswer().message;
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <Card className="max-w-md p-6 text-center">
        <p className="font-medium">{title}</p>
        <p className="mt-1 text-sm text-muted">{message}</p>
        {offline && <p className="mt-1 text-sm text-muted">{isInstalled() ? notKept : "Only the installed app keeps a copy to look at without one."}</p>}
        <Button className="mt-4" onClick={onRetry}>
          Try again
        </Button>
        {children}
      </Card>
    </div>
  );
}

export function ErrorText({ children, ref }: { children: ReactNode; ref?: Ref<HTMLParagraphElement> }) {
  if (!children) return null;
  return (
    <p ref={ref} className="scroll-mb-4 rounded-lg bg-owe-soft px-3 py-2 text-sm text-owe">
      {children}
    </p>
  );
}

/** What went wrong with something that has no place of its own to say so. It's above the page until it's tapped. */
export function FailedAlert({ message, onClose }: { message: string | null; onClose: () => void }) {
  if (!message) return null;
  return createPortal(
    <div role="alert" className="fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 mx-auto max-w-sm rounded-lg shadow-lg">
      <button type="button" onClick={onClose} className="block w-full text-left">
        <ErrorText>{message}</ErrorText>
      </button>
    </div>,
    document.body,
  );
}

export const today = () => isoDate(new Date());

/** The day it is here at that time, as "2026-01-31". */
export function isoDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatDate(iso: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }) {
  // Date-only strings are parsed as UTC by default; pin them to local midnight instead.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00`) : new Date(iso);
  return d.toLocaleDateString(undefined, opts);
}

function timeAgo(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function TimeAgo({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={new Date(iso).toLocaleString()}>
      {timeAgo(iso)}
    </time>
  );
}
