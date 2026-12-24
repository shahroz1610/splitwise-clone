import type { Frequency } from "./types";

/** How often something can repeat. When exactly is up to occurrence_date in the database, and nothing else. */
export const FREQUENCIES: { id: Frequency; label: string }[] = [
  { id: "weekly", label: "Every week" },
  { id: "fortnightly", label: "Every 2 weeks" },
  { id: "monthly", label: "Every month" },
  { id: "yearly", label: "Every year" },
];

export const isFrequency = (value: unknown): value is Frequency => FREQUENCIES.some((f) => f.id === value);

export const frequencyLabel = (id: Frequency) => FREQUENCIES.find((f) => f.id === id)!.label;

/** How long ago the first one can be. They're all added at once, so this keeps a typo in the year from adding hundreds. */
export const MAX_DAYS_BACK = 366;
