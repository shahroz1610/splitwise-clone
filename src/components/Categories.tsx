"use client";

import { Check, Pencil, Plus, Trash2 } from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { CATEGORY_COLORS, CATEGORY_ICONS, categoryIcon, DEFAULT_ICON, GENERAL, MAX_CATEGORIES, pickColor } from "@/lib/categories";
import type { Category } from "@/lib/types";
import { useGroup } from "./store";
import { Button, Card, closeEditor, cx, ErrorText, Field, IconButton, Input } from "./ui";

/** An icon and what's behind it. Mixed with the text's colour, because a pale one couldn't be made out in the light, nor a deep one in the dark. */
const tint = (color: string) => ({ background: `color-mix(in srgb, ${color} 18%, var(--surface))`, color: `color-mix(in srgb, ${color} 60%, var(--fg))` });

export function CategoriesCard() {
  const { state, category } = useGroup();
  const { categories, expenses } = state!;
  /** The category being changed or removed, or "new". */
  const [open, setOpen] = useState<{ id: string; action: "edit" | "remove" } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  function start(button: HTMLButtonElement, id: string, action: "edit" | "remove") {
    opener.current = button;
    setOpen({ id, action });
  }
  /** The keyboard goes back to what opened it, or to the heading if that goes away too. */
  const close: Close = (editor, removed = false) =>
    closeEditor(
      editor,
      () => setOpen(null),
      () => (removed ? heading : opener).current,
    );

  const isFull = categories.length >= MAX_CATEGORIES;
  return (
    <div className="max-w-2xl">
      <div className="flex items-center justify-between gap-3">
        <h2 ref={heading} tabIndex={-1} className="text-title outline-none">
          Categories
        </h2>
        {/* Hidden rather than gone while adding one, so it can have the focus back. */}
        <Button className={cx(open?.id === "new" && "invisible")} onClick={(e) => start(e.currentTarget, "new", "edit")} disabled={isFull}>
          <Plus size={18} aria-hidden /> Add category
        </Button>
      </div>
      <p className="mt-1 mb-4 text-muted">
        What expenses in this group can be filed under. Changes apply to everyone.
        {isFull && ` ${MAX_CATEGORIES} is the most a group can have.`}
      </p>
      {open?.id === "new" && (
        <Card className="mb-4">
          <CategoryEditor category={null} onClose={close} />
        </Card>
      )}
      <Card>
        <ul className="divide-y-2 divide-rule">
          {categories.map((c) => {
            const Icon = categoryIcon(c.icon);
            const action = open?.id === c.id ? open.action : null;
            return (
              <li key={c.id}>
                <div className="flex min-h-14 items-center gap-1 py-1.5 pr-2 pl-4">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control" style={tint(c.color)}>
                    <Icon size={18} aria-hidden />
                  </span>
                  <span className="mx-2 min-w-0 flex-1">
                    <span className="block font-semibold break-words">{c.label}</span>
                    {c.id === GENERAL && <span className="block text-small text-muted">Can&apos;t be removed</span>}
                  </span>
                  <IconButton label={`Edit ${c.label}`} onClick={(e) => start(e.currentTarget, c.id, "edit")}>
                    <Pencil size={18} />
                  </IconButton>
                  {c.id !== GENERAL && (
                    <IconButton label={`Remove ${c.label}`} onClick={(e) => start(e.currentTarget, c.id, "remove")}>
                      <Trash2 size={18} />
                    </IconButton>
                  )}
                </div>
                {action === "edit" && <CategoryEditor category={c} onClose={close} />}
                {action === "remove" && (
                  <RemoveCategory category={c} count={expenses.filter((e) => e.category === c.id).length} general={category(GENERAL).label} onClose={close} />
                )}
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}

type Close = (editor: HTMLElement | null, removed?: boolean) => void;

/** Runs a request, then closes the editor it came from. Shows what went wrong otherwise. */
function useSave(editor: RefObject<HTMLElement | null>, onClose: (editor: HTMLElement | null) => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(request: () => Promise<unknown>) {
    const saved = editor.current;
    setBusy(true);
    setError(null);
    try {
      await request();
      onClose(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
      setBusy(false);
    }
  }
  return { error, busy, run };
}

function RemoveCategory({ category, count, general, onClose }: { category: Category; count: number; general: string; onClose: Close }) {
  const { api } = useGroup();
  const area = useRef<HTMLDivElement>(null);
  const { error, busy, run } = useSave(area, (saved) => onClose(saved, true));
  return (
    <div ref={area} className="space-y-3 px-4 pt-1 pb-4">
      <p>{count === 0 ? "No expenses use this category." : `${count} ${count === 1 ? "expense" : "expenses"} will move to “${general}”.`}</p>
      <ErrorText>{error}</ErrorText>
      <div className="flex justify-end gap-2">
        <Button onClick={() => onClose(area.current)}>Keep</Button>
        <Button variant="primary" disabled={busy} onClick={() => run(() => api("DELETE", `/categories/${category.id}`))}>
          Remove
        </Button>
      </div>
    </div>
  );
}

/** Add a category, or change one. */
function CategoryEditor({ category, onClose }: { category: Category | null; onClose: Close }) {
  const { state, api, say } = useGroup();
  const [label, setLabel] = useState(category?.label ?? "");
  const [icon, setIcon] = useState(category?.icon ?? DEFAULT_ICON);
  const [color, setColor] = useState(() => category?.color ?? pickColor(state!.categories, Object.keys(CATEGORY_COLORS)));
  const form = useRef<HTMLFormElement>(null);
  const { error, busy, run } = useSave(form, onClose);

  return (
    <form
      ref={form}
      className="space-y-4 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const all = { label: label.trim(), icon, color };
        // Only what was changed here, so that nothing someone else changed goes back to what it was.
        const changed = Object.fromEntries(Object.entries(all).filter(([key, value]) => value !== category?.[key as keyof typeof all]));
        run(async () => {
          if (category) return api("PATCH", `/categories/${category.id}`, changed);
          await api("POST", "/categories", all);
          // It's at the end of the list, which may be further down.
          say("Category added");
        });
      }}
    >
      <Field label="Category name">
        <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} autoFocus placeholder="Pets" />
      </Field>
      <fieldset className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-1">
        <legend className="mb-1.5 text-sm font-semibold">Icon</legend>
        {Object.entries(CATEGORY_ICONS).map(([name, Icon]) => (
          <button
            key={name}
            type="button"
            onClick={() => setIcon(name)}
            aria-label={name.replace("-", " ")}
            aria-pressed={icon === name}
            className={cx(
              "flex h-11 touch-manipulation items-center justify-center rounded-control",
              icon === name ? "ring-2 ring-accent" : "text-muted hover:bg-subtle hover:text-fg",
            )}
            style={icon === name ? tint(color) : undefined}
          >
            <Icon size={20} strokeWidth={icon === name ? 2.25 : 1.75} aria-hidden />
          </button>
        ))}
      </fieldset>
      <fieldset className="-mx-1.5 flex flex-wrap">
        <legend className="mx-1.5 mb-0.5 text-sm font-semibold">
          Colour <span className="font-normal text-muted">{CATEGORY_COLORS[color]}</span>
        </legend>
        {Object.entries(CATEGORY_COLORS).map(([value, name]) => (
          <button
            key={value}
            type="button"
            onClick={() => setColor(value)}
            aria-label={name}
            aria-pressed={color === value}
            className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-control"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-full" style={{ background: value }}>
              {color === value && (
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-surface text-fg">
                  <Check size={14} strokeWidth={2.25} aria-hidden />
                </span>
              )}
            </span>
          </button>
        ))}
      </fieldset>
      <ErrorText>{error}</ErrorText>
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={() => onClose(form.current)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !label.trim()}>
          {category ? "Save category" : "Add"}
        </Button>
      </div>
    </form>
  );
}
