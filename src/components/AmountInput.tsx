"use client";

import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { readAmount } from "@/lib/calculator";
import { cx, Input, useLocked } from "./ui";

const SYMBOLS = [
  ["+", "Plus"],
  ["−", "Minus"],
  ["×", "Times"],
  ["÷", "Divided by"],
  ["(", "Open bracket"],
  [")", "Close bracket"],
];

/** For the currency or sign inside of a field, as its `suffix`. */
export const suffixClass = "pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-small text-muted";

/**
 * An amount that can also be typed as a sum, with what it comes to shown underneath. The keypad phones show for amounts
 * has no operators, so touch screens get buttons for them while the field is in use. In a grid or a flex box that wraps, those get a line of their own.
 */
export function AmountInput({
  label,
  value,
  onChange,
  fmt,
  decimals,
  suffix,
  className,
  wrapperClassName,
  readOnly,
  onSymbolsGone,
  ...props
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  fmt: (cents: number) => string;
  /** How many the currency has, if that isn't two. */
  decimals?: number;
  suffix?: ReactNode;
  className?: string;
  wrapperClassName?: string;
  placeholder?: string;
  autoFocus?: boolean;
  readOnly?: boolean;
  /** The buttons are about to go, a moment after the field was left. */
  onSymbolsGone?: () => void;
  "aria-invalid"?: boolean;
} & Pick<ComponentProps<"input">, "id" | "name" | "onKeyDown" | "enterKeyHint">) {
  const input = useRef<HTMLInputElement>(null);
  const locked = useLocked();
  const [active, setActive] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  const { cents, error, isSum } = readAmount(value, decimals);

  function insert(symbol: string) {
    const el = input.current!;
    el.focus();
    // Unlike setting the value from React, this keeps the cursor where it was. The event is what tells React.
    el.setRangeText(symbol, el.selectionStart ?? value.length, el.selectionEnd ?? value.length, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  return (
    <>
      <div className={cx("relative", wrapperClassName)}>
        <Input
          {...props}
          readOnly={readOnly}
          ref={input}
          inputMode="decimal"
          autoComplete="off"
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => {
            clearTimeout(leaving.current);
            setActive(true);
          }}
          onBlur={() => {
            // Not straight away: what's below moves up, and the tap that caused this would land on something else.
            leaving.current = setTimeout(() => {
              onSymbolsGone?.();
              setActive(false);
            }, 300);
          }}
          className={className}
        />
        {suffix}
      </div>
      {active && !readOnly && !locked && (
        <div className="order-last col-span-full hidden basis-full grid-cols-6 gap-1.5 pointer-coarse:grid">
          {SYMBOLS.map(([symbol, name]) => (
            <button
              key={symbol}
              type="button"
              tabIndex={-1}
              aria-label={name}
              // Keeps the field focused, and with it the keypad open.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(symbol)}
              className="h-11 touch-manipulation rounded-control bg-subtle text-lg active:bg-border"
            >
              {symbol}
            </button>
          ))}
        </div>
      )}
      {isSum && <output className={cx("order-last col-span-full block basis-full text-right text-small text-muted", !error && "tabular")}>{error ?? `= ${fmt(cents)}`}</output>}
    </>
  );
}
