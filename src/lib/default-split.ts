import { joinNames } from "./names";
import type { DefaultSplit, Member } from "./types";

/**
 * The default split, if new expenses can start out with it. Not when someone in it has left since: their part would have to go
 * to others, and nobody agreed on that. It counts again if they come back.
 */
export function usableDefault(split: DefaultSplit | null, activeMembers: Pick<Member, "id">[]): DefaultSplit | null {
  const active = new Set(activeMembers.map((m) => m.id));
  return split?.entries.every((e) => active.has(e.member_id)) ? split : null;
}

/** For example "equally between Anna and Ben", "Anna 60%, Ben 40%" or "Anna 2 shares, Ben 1 share". */
export function describeSplit({ split_type, entries }: DefaultSplit, name: (id: string) => string): string {
  const names = entries.map((e) => name(e.member_id));
  if (split_type === "equal") return names.length === 1 ? `everything for ${names[0]}` : `equally between ${joinNames(names)}`;
  return entries.map((e, i) => `${names[i]} ${split_type === "percent" ? `${e.value}%` : `${e.value} ${e.value === 1 ? "share" : "shares"}`}`).join(", ");
}
