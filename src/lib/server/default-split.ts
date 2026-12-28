import "server-only";
import { computeSplits } from "../splits";
import type { DefaultSplit, Member } from "../types";
import { HttpError } from "./errors";
import { readEntries } from "./expense";

const TYPES: DefaultSplit["split_type"][] = ["equal", "percent", "shares"];

/** Validate a default split, by the same rules as an expense's, except that everyone in it has to be active. */
export function readDefaultSplit(input: unknown, members: Map<string, Member>): DefaultSplit {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const type = body.split_type as DefaultSplit["split_type"];
  if (!TYPES.includes(type)) throw new HttpError(400, "A default split can be equal, by percentages or by shares.");
  const entries = readEntries(body.entries);
  for (const { member_id } of entries) {
    const member = members.get(member_id);
    if (!member) throw new HttpError(400, "One of the selected people no longer exists.");
    if (member.archived) throw new HttpError(400, `${member.name} is no longer in the group.`);
  }
  // Any amount will do: whether a split adds up doesn't depend on it.
  const result = computeSplits(10_000, type, entries);
  if (!result.ok) throw new HttpError(400, result.error);
  return { split_type: type, entries: type === "equal" ? entries.map((e) => ({ ...e, value: 0 })) : entries.filter((e) => e.value > 0) };
}
