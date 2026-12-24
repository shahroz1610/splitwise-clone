"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { CATEGORY_COLORS, CATEGORY_ICONS, categoryIcon, DEFAULT_ICON, GENERAL, MAX_CATEGORIES, pickColor } from "@/lib/categories";
import type { Category } from "@/lib/types";
import { useGroup } from "./store";
import { Button, Card, cx, ErrorText, Field, Input } from "./ui";

export function CategoriesCard() {
  const { state, category } = useGroup();
  const { categories, expenses } = state!;
  /** The category being changed or removed, or "new". */
  const [open, setOpen] = useState<{ id: string; action: "edit" | "remove" } | null>(null);
  const close = () => setOpen(null);

  return (
    <Card className="p-5">
      <p className="text-sm font-medium">Categories</p>
      <p className="text-xs text-muted">What expenses in this group can be filed under. Changes apply to everyone.</p>
      <ul className="mt-3 divide-y divide-border">
        {categories.map((c) => {
          const Icon = categoryIcon(c.icon);
          const action = open?.id === c.id ? open.action : null;
          return (
            <li key={c.id} className="py-1.5">
              <div className="flex items-center gap-3">
                <span className="rounded-lg p-1.5" style={{ background: `${c.color}1f`, color: c.color }}>
                  <Icon size={16} />
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">{c.label}</span>
                <button
                  type="button"
                  onClick={() => setOpen({ id: c.id, action: "edit" })}
                  className="rounded-md p-2 text-muted hover:bg-subtle hover:text-fg"
                  aria-label={`Edit ${c.label}`}
                >
                  <Pencil size={15} />
                </button>
                {c.id === GENERAL ? (
                  <span className="w-[31px]" />
                ) : (
                  <button
                    type="button"
                    onClick={() => setOpen({ id: c.id, action: "remove" })}
                    className="rounded-md p-2 text-muted hover:bg-subtle hover:text-danger"
                    aria-label={`Remove ${c.label}`}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
              {action === "edit" && <CategoryEditor category={c} onClose={close} />}
              {action === "remove" && <RemoveCategory category={c} count={expenses.filter((e) => e.category === c.id).length} general={category(GENERAL).label} onClose={close} />}
            </li>
          );
        })}
      </ul>
      {open?.id === "new" ? (
        <CategoryEditor category={null} onClose={close} />
      ) : (
        <div className="mt-3 flex items-center gap-3">
          <Button size="sm" onClick={() => setOpen({ id: "new", action: "edit" })} disabled={categories.length >= MAX_CATEGORIES}>
            <Plus size={14} /> Add category
          </Button>
          {categories.length >= MAX_CATEGORIES && <span className="text-xs text-muted">{MAX_CATEGORIES} is the most a group can have.</span>}
        </div>
      )}
    </Card>
  );
}

/** Runs a request, then closes. Shows what went wrong otherwise. */
function useSave(onClose: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(request: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await request();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
      setBusy(false);
    }
  }
  return { error, busy, run };
}

function RemoveCategory({ category, count, general, onClose }: { category: Category; count: number; general: string; onClose: () => void }) {
  const { api } = useGroup();
  const { error, busy, run } = useSave(onClose);
  return (
    <div className="space-y-2 py-2">
      <p className="text-sm text-muted">{count === 0 ? "No expenses use this category." : `${count} ${count === 1 ? "expense" : "expenses"} will move to “${general}”.`}</p>
      <ErrorText>{error}</ErrorText>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          Keep
        </Button>
        <Button size="sm" variant="danger" disabled={busy} onClick={() => run(() => api("DELETE", `/categories/${category.id}`))}>
          Remove
        </Button>
      </div>
    </div>
  );
}

/** Add a category, or change one. */
function CategoryEditor({ category, onClose }: { category: Category | null; onClose: () => void }) {
  const { state, api } = useGroup();
  const [label, setLabel] = useState(category?.label ?? "");
  const [icon, setIcon] = useState(category?.icon ?? DEFAULT_ICON);
  const [color, setColor] = useState(() => category?.color ?? pickColor(state!.categories, Object.keys(CATEGORY_COLORS)));
  const { error, busy, run } = useSave(onClose);

  return (
    <form
      className="space-y-3 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => api(category ? "PATCH" : "POST", category ? `/categories/${category.id}` : "/categories", { label: label.trim(), icon, color }));
      }}
    >
      <Field label="Category name">
        <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} autoFocus placeholder="Pets" />
      </Field>
      <fieldset className="grid grid-cols-7 gap-1 sm:grid-cols-9">
        <legend className="mb-1.5 text-[13px] font-medium text-muted">Icon</legend>
        {Object.entries(CATEGORY_ICONS).map(([name, Icon]) => (
          <button
            key={name}
            type="button"
            onClick={() => setIcon(name)}
            aria-label={name.replace("-", " ")}
            aria-pressed={icon === name}
            className={cx("flex h-10 items-center justify-center rounded-lg", icon === name ? "ring-2 ring-fg" : "text-muted hover:bg-subtle hover:text-fg")}
            style={icon === name ? { background: `${color}1f`, color } : undefined}
          >
            <Icon size={18} />
          </button>
        ))}
      </fieldset>
      <fieldset className="flex flex-wrap gap-2.5">
        <legend className="mb-1.5 text-[13px] font-medium text-muted">Colour</legend>
        {Object.entries(CATEGORY_COLORS).map(([value, name]) => (
          <button
            key={value}
            type="button"
            onClick={() => setColor(value)}
            aria-label={name}
            aria-pressed={color === value}
            className={cx("h-8 w-8 rounded-full", color === value && "ring-2 ring-fg ring-offset-2 ring-offset-surface")}
            style={{ background: value }}
          />
        ))}
      </fieldset>
      <ErrorText>{error}</ErrorText>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={busy || !label.trim()}>
          {category ? "Save category" : "Add"}
        </Button>
      </div>
    </form>
  );
}
