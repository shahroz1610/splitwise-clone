"use client";

import { ChevronDown, ChevronRight, Info, type LucideIcon, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import {
  type ComponentProps,
  createContext,
  Fragment,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { isInstalled } from "@/lib/device";
import { NoAnswer } from "@/lib/request";
import type { Member } from "@/lib/types";

/** The parts below have their own look in `@layer components` of globals.css, so any utility that's passed to them wins, in whatever order they are here. */
export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

// The same as `lg:`.
const WIDE = "(width >= 64rem)";
const onWidth = (changed: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};
/** Whether there's room for columns. Only for what mustn't be there at all otherwise: anything that only looks different is up to the styles. */
export function useWide() {
  return useSyncExternalStore(
    onWidth,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
}

/**
 * Put `<Locked value>` around a form's fields while it's being saved, so nothing that's typed by then is dropped. Fields become read-only rather than
 * disabled, because that keeps the focus if it fails.
 */
export const Locked = createContext(false);
export const useLocked = () => useContext(Locked);

type Variant = "primary" | "secondary" | "ghost" | "danger";

type Size = "sm" | "md" | "lg";

/** For links that look like a button. */
export function buttonClass(variant: Variant = "secondary", size: Size = "md") {
  // The first button for deleting something looks like any other, and has an icon that says it.
  return cx("ui-button", `ui-button-${variant === "danger" ? "secondary" : variant}`, size !== "md" && `ui-button-${size}`);
}

export function Button({ variant, size, className, disabled, ...props }: ComponentProps<"button"> & { variant?: Variant; size?: Size }) {
  const locked = useLocked();
  return <button {...props} disabled={disabled || locked} className={cx(buttonClass(variant, size), className)} />;
}

/** A button that's only an icon, which is what `children` is. */
export function IconButton({ label, className, disabled, ...props }: Omit<ComponentProps<"button">, "aria-label"> & { label: string }) {
  const locked = useLocked();
  return <button type="button" title={label} {...props} aria-label={label} disabled={disabled || locked} className={cx("ui-icon-button", className)} />;
}

export const inputClass = "ui-input";

export function Input({ className, readOnly, ...props }: ComponentProps<"input">) {
  const locked = useLocked();
  return <input {...props} readOnly={readOnly || locked} className={cx(inputClass, className)} />;
}

export function Select({ className, children, disabled, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  const locked = useLocked();
  return (
    <select {...props} disabled={disabled || locked} className={cx(inputClass, "ui-select", className)}>
      {children}
    </select>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className="block space-y-1.5">
      <span className="block text-sm font-semibold">{label}</span>
      {children}
      {hint && <span className="block text-small text-muted">{hint}</span>}
    </label>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("ui-card", className)}>{children}</div>;
}

/** Between two parts of a card. */
export function CardRule({ className }: { className?: string }) {
  return <hr className={cx("border-t-2 border-rule", className)} />;
}

/** The heading above a card or a part of the page, with something to do next to it if there's any `action`. */
export function SectionTitle({
  as: Heading = "h2",
  action,
  className,
  children,
  ...props
}: { as?: "h2" | "h3"; action?: ReactNode; className?: string; children: ReactNode } & Pick<ComponentProps<"h2">, "id" | "ref" | "tabIndex">) {
  const heading = (
    <Heading {...props} className={cx("text-section", action ? "min-w-0" : className)}>
      {children}
    </Heading>
  );
  if (!action) return heading;
  return (
    <div className={cx("flex items-center justify-between gap-3", className)}>
      {heading}
      {action}
    </div>
  );
}

/** What amounts are in, for everything in a group. */
export const Currency = createContext("USD");

const moneyFormats = new Map<string, Intl.NumberFormat>();
/** As in formatMoney, but in parts. */
function moneyParts(cents: number, currency: string) {
  let format = moneyFormats.get(currency);
  if (!format) {
    try {
      format = new Intl.NumberFormat(undefined, { style: "currency", currency });
    } catch {
      format = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    moneyFormats.set(currency, format);
  }
  return format.formatToParts(cents / 100);
}

/** An amount with a small, raised currency sign, for where it's at least 18px. As text it's the same as from formatMoney, which is for anything smaller and for sentences. */
export function Money({ cents, currency, className }: { cents: number; currency?: string; className?: string }) {
  const own = useContext(Currency);
  return (
    <span className={cx("whitespace-nowrap tabular", className)}>
      {moneyParts(cents, currency ?? own).map((part, i) => {
        const look = part.type === "currency" ? "ui-money-sign" : part.type === "minusSign" ? "ui-money-minus" : null;
        const key = i;
        return look ? (
          <span key={key} className={look}>
            {part.value}
          </span>
        ) : (
          <Fragment key={key}>{part.value}</Fragment>
        );
      })}
    </span>
  );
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
    // Two don't fit into a small one at a size that can be read.
    .slice(0, size < 32 ? 1 : 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span
      className="ui-avatar"
      style={{ width: size, height: size, fontSize: Math.max(12, size * 0.38), "--person": member?.color ?? "var(--field)" } as React.CSSProperties}
      aria-hidden
    >
      {initials}
    </span>
  );
}

/** Where dialogs go when there's room for them next to the page: undefined if this page has no such column, null until it's there. */
export const DialogColumn = createContext<HTMLElement | null | undefined>(undefined);

/** The dialogs that are open, the topmost last, and where the keyboard was before each: the latest place first, because that one may be gone when it closes. */
const openDialogs: { root: HTMLElement; openers: HTMLElement[] }[] = [];

function findOpeners(): HTMLElement[] {
  const active = document.activeElement;
  const opener = active instanceof HTMLElement && active !== document.body ? active : null;
  // From within a dialog, which may be about to go, it's also what opened that one.
  const below = openDialogs.findLast((d) => !opener || d.root.contains(opener));
  return [...(opener ? [opener] : []), ...(below?.openers ?? [])];
}

const CAN_FOCUS = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]";

/** Tab goes around within `root`. */
function keepInside(e: KeyboardEvent, root: HTMLElement) {
  // The browser does it itself for one of its own on top of this.
  if (root.querySelector("dialog[open]")) return;
  const all = [...root.querySelectorAll<HTMLElement>(CAN_FOCUS)].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
  const active = document.activeElement;
  const inside = active !== root && root.contains(active);
  const next = e.shiftKey ? (!inside || active === all[0]) && all.at(-1) : (!inside || active === all.at(-1)) && all[0];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

interface ModalProps {
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Buttons, the main one last. Anything else goes on a line above them. */
  footer?: ReactNode;
  /** With more room where it's in the middle of the screen. */
  wide?: boolean;
  /** On a phone, as high as the screen: for long forms. */
  full?: boolean;
}

/**
 * A sheet over the page, or with enough room a panel in the column next to it, where the page can still be used. Pages without that column have it in the
 * middle of the screen. The elements are the same in each, so nothing typed is lost when a window changes its size.
 */
export function Modal({ open, ...props }: ModalProps & { open: boolean }) {
  const column = useContext(DialogColumn);
  if (!open || column === null) return null;
  const dialog = <OpenModal {...props} inColumn={column !== undefined} />;
  return column ? createPortal(dialog, column) : dialog;
}

function OpenModal({ onClose, title, children, footer, wide, full, inColumn }: ModalProps & { inColumn: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const beside = useWide() && inColumn;
  // While it's first rendered, because by the time it's there a field in it may have the focus, and a dialog it replaces is gone.
  const [openers] = useState(findOpeners);
  const [replaces] = useState(() => openDialogs.length > 0);

  useLayoutEffect(() => {
    const el = root.current!;
    const entry = { root: el, openers };
    openDialogs.push(entry);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    return () => {
      openDialogs.splice(openDialogs.indexOf(entry), 1);
      const isFree = () => !document.activeElement || document.activeElement === document.body;
      if (!isFree() && !el.contains(document.activeElement)) return;
      // Once it's gone. If another one took its place, that has the focus by then.
      queueMicrotask(() => {
        if (isFree()) openers.find((o) => o.isConnected && o.getClientRects().length > 0)?.focus({ preventScroll: true });
      });
    };
  }, [openers]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (openDialogs.at(-1)?.root !== root.current) return;
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
      else if (e.key === "Tab" && !beside) keepInside(e, root.current!);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, beside]);

  useEffect(() => {
    if (beside) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [beside]);

  return (
    <div
      ref={root}
      role="dialog"
      aria-modal={beside ? undefined : true}
      aria-label={title}
      tabIndex={-1}
      className={cx("fixed inset-0 z-50 flex items-end justify-center outline-none", inColumn ? "lg:absolute lg:z-10 lg:py-5 lg:pr-6" : "lg:items-center lg:p-6")}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the Close button, which is next to it */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog, see above */}
      <div className={cx("absolute inset-0 bg-backdrop", inColumn && "lg:hidden")} onClick={onClose} />
      <div
        className={cx(
          "relative flex w-full max-w-[40rem] flex-col rounded-t-[1.25rem] border-t border-(--card-line) bg-surface lg:rounded-card lg:border",
          !replaces && "max-lg:animate-sheet",
          full ? "h-[calc(100dvh-max(0.75rem,env(safe-area-inset-top)))]" : "max-h-[92dvh]",
          inColumn ? "lg:h-full lg:max-h-none lg:max-w-none lg:shadow-card" : cx("lg:h-auto lg:max-h-full lg:shadow-floating", wide ? "lg:max-w-xl" : "lg:max-w-md"),
        )}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 py-2 pr-2 pl-5">
          <h2 className="min-w-0 truncate text-section">{title}</h2>
          {/* Not an IconButton: closing works while the form is locked. */}
          <button type="button" onClick={onClose} className="ui-icon-button" aria-label="Close" title="Close">
            <X size={20} />
          </button>
        </div>
        <div className={cx("@container min-h-0 flex-auto overflow-y-auto px-5 pt-1", footer ? "pb-4" : "pb-[max(1.25rem,env(safe-area-inset-bottom))]")}>{children}</div>
        {footer && (
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t-2 border-rule px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] [&>*]:basis-full [&>button]:flex-1 [&>button]:basis-0 [&>button:last-child:not(:first-child)]:flex-[2]">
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
      // The room above and below it is for fingers, and overlaps what's around it.
      className="-my-2.5 flex h-11 w-11 shrink-0 touch-manipulation items-center rounded-control"
    >
      <span className={cx("relative h-6 w-11 rounded-full transition-colors", checked ? "bg-accent" : "bg-field")}>
        <span className={cx("absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-surface transition-transform", checked && "translate-x-5")} />
      </span>
    </button>
  );
}

/** A choice between a few things, all of them visible. */
export function Segmented({ options, value, onChange, className }: { options: { id: string; label: string }[]; value: string; onChange: (v: string) => void; className?: string }) {
  const locked = useLocked();
  return (
    <div className={cx("ui-segments", className)}>
      {options.map((o) => (
        <button key={o.id} type="button" disabled={locked} onClick={() => onChange(o.id)} aria-pressed={value === o.id} className="ui-segment">
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A part of a form that's folded up, with a line that says what's in it. That stays mounted, so nothing typed is lost. It's up to the caller whether it's
 * open if `open` is passed, and otherwise it starts out as `defaultOpen` says. It opens by itself when the browser refuses to send what's in it.
 */
export function Disclosure({
  label,
  summary,
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  className,
  children,
}: {
  label: string;
  summary?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const locked = useLocked();
  const id = useId();
  const [own, setOwn] = useState(defaultOpen);
  const open = controlled ?? own;
  function change(next: boolean) {
    setOwn(next);
    onOpenChange?.(next);
  }
  return (
    <div
      className={className}
      // Right away, because next the browser puts the keyboard there.
      onInvalidCapture={() => !open && flushSync(() => change(true))}
    >
      <button
        type="button"
        disabled={locked}
        onClick={() => change(!open)}
        aria-expanded={open}
        aria-controls={id}
        className="flex min-h-11 w-full touch-manipulation items-center gap-3 rounded-control text-left"
      >
        <span className="shrink-0 text-sm font-semibold">{label}</span>
        <span className="min-w-0 flex-1 truncate text-right text-sm text-muted">{summary}</span>
        <ChevronDown size={18} className={cx("shrink-0 text-muted transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      <div id={id} hidden={!open} className="pt-1 pb-3">
        {children}
      </div>
    </div>
  );
}

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
}

/** A button with a few things to do behind it. `header` is above them and only to read. `label` has to contain what's to read on the button. */
export function Menu({
  label,
  trigger,
  header,
  items,
  side = "bottom",
  align = "end",
  className,
}: {
  label: string;
  trigger: ReactNode;
  header?: ReactNode;
  items: MenuItem[];
  side?: "bottom" | "top";
  align?: "start" | "end";
  className?: string;
}) {
  const id = useId();
  /** Which of the items gets the keyboard when it opens, or null while it's closed. */
  const [open, setOpen] = useState<"first" | "last" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const all = () => [...root.current!.querySelectorAll<HTMLElement>("[role=menuitem]")];

  useEffect(() => {
    if (!open) return;
    const items = root.current!.querySelectorAll<HTMLElement>("[role=menuitem]");
    items[open === "first" ? 0 : items.length - 1]?.focus();
    const onPointer = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(null);
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  function close() {
    setOpen(null);
    button.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const { key } = e;
    if (!open) {
      if (key !== "ArrowDown" && key !== "ArrowUp") return;
      e.preventDefault();
      return setOpen(key === "ArrowDown" ? "first" : "last");
    }
    if (key === "Tab") return setOpen(null);
    const list = all();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (at + 1) % list.length, ArrowUp: at <= 0 ? list.length - 1 : at - 1, Home: 0, End: list.length - 1 }[key];
    if (key !== "Escape" && to === undefined) return;
    // Also so that Escape doesn't close a dialog that's open next to this.
    e.preventDefault();
    if (to === undefined) close();
    else list[to].focus();
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only listens for keys of the button and the menu in it
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open !== null}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(open ? null : "first")}
        className={cx("flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-control", className)}
      >
        {trigger}
      </button>
      {open && (
        <div
          className={cx(
            "absolute z-40 w-64 max-w-[calc(100vw-2rem)] rounded-card border border-border bg-surface p-1.5 shadow-floating",
            side === "bottom" ? "top-full mt-1" : "bottom-full mb-1",
            align === "end" ? "right-0" : "left-0",
          )}
        >
          {header && <div className="px-3 py-2 text-small text-muted">{header}</div>}
          <div id={id} role="menu" aria-label={label}>
            {items.map(({ label, icon: Icon, onSelect }) => (
              <button
                key={label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close();
                  onSelect();
                }}
                className="flex min-h-11 w-full touch-manipulation items-center gap-3 rounded-control px-3 text-left font-medium hover:bg-subtle"
              >
                {Icon && <Icon size={18} className="shrink-0 text-muted" aria-hidden />}
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A line of a list, at least 44px high. With `onClick` it's a button and with `href` a link, and then nothing in it can be either. */
export function Row({
  icon,
  title,
  detail,
  end,
  chevron,
  onClick,
  href,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  /** At the right: an amount, a switch or buttons. */
  end?: ReactNode;
  chevron?: boolean;
  onClick?: () => void;
  href?: string;
  className?: string;
}) {
  const inner = (
    <>
      {icon && <span className="flex shrink-0 items-center text-muted">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block font-semibold break-words">{title}</span>
        {detail && <span className="block text-small text-muted">{detail}</span>}
      </span>
      {end && <span className="shrink-0 text-right">{end}</span>}
      {chevron && <ChevronRight size={18} className="shrink-0 text-muted" aria-hidden />}
    </>
  );
  const look = cx("ui-row", className);
  if (href)
    return (
      <Link href={href} className={look}>
        {inner}
      </Link>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={look}>
        {inner}
      </button>
    );
  return <div className={look}>{inner}</div>;
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <div className="mb-3 text-muted">{icon}</div>
      <p className="text-section">{title}</p>
      {children && <div className="mt-1 max-w-sm text-muted">{children}</div>}
    </div>
  );
}

/** Stands for something that's still loading, in its place and size. Whatever these are in needs `role="status"` and a name. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("ui-skeleton", className)} aria-hidden />;
}

/** Full-screen spinner. */
export function Loading() {
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-field/40 border-t-accent" role="status" aria-label="Loading" />
    </div>
  );
}

/** Full-screen error with a way to retry. `notKept` is for the installed app without a connection, which shows a copy if it has one. */
export function LoadFailed({ title, message, notKept, onRetry, children }: { title: string; message: string; notKept?: string; onRetry: () => void; children?: ReactNode }) {
  const offline = notKept !== undefined && message === new NoAnswer().message;
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <Card className="max-w-md p-6 text-center">
        <p className="text-section">{title}</p>
        <p className="mt-1 text-muted">{message}</p>
        {offline && <p className="mt-1 text-muted">{isInstalled() ? notKept : "Only the installed app keeps a copy to look at without one."}</p>}
        <Button className="mt-4" onClick={onRetry}>
          Try again
        </Button>
        {children}
      </Card>
    </div>
  );
}

/** Something to know, or with `tone="alert"` something that's wrong or uncertain. `action` is a small button at its end. */
export function Notice({
  tone = "info",
  icon: Icon = tone === "alert" ? TriangleAlert : Info,
  action,
  className,
  children,
  ...props
}: { tone?: "info" | "alert"; icon?: LucideIcon; action?: ReactNode; className?: string; children: ReactNode } & Pick<ComponentProps<"div">, "role" | "ref">) {
  return (
    <div {...props} className={cx("ui-notice", tone === "alert" && "ui-notice-alert", className)}>
      <Icon size={18} className={cx("mt-px shrink-0", tone === "info" && "text-muted")} aria-hidden />
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** What went wrong. Screen readers say it when it appears. */
export function ErrorText({ children, ref }: { children: ReactNode; ref?: Ref<HTMLParagraphElement> }) {
  if (!children) return null;
  return (
    <p ref={ref} role="alert" className="ui-notice ui-notice-alert scroll-mb-4">
      <TriangleAlert size={18} className="mt-px shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </p>
  );
}

/** What went wrong with something that has no place of its own to say so. It's above the page until it's tapped. */
export function FailedAlert({ message, onClose }: { message: string | null; onClose: () => void }) {
  if (!message) return null;
  return createPortal(
    <div role="alert" className="fixed inset-x-4 bottom-[calc(var(--bar-height)+0.75rem+env(safe-area-inset-bottom))] z-60 mx-auto max-w-sm rounded-control shadow-floating">
      <button type="button" onClick={onClose} className="block w-full text-left">
        <Notice tone="alert">{message}</Notice>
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
