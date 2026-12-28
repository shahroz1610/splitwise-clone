import { isDeepStrictEqual } from "node:util";
import { describeSplit } from "@/lib/default-split";
import { CURRENCIES } from "@/lib/money";
import { readDefaultSplit } from "@/lib/server/default-split";
import { check, HttpError, logActivity, mutation, str } from "@/lib/server/http";
import { changedSince } from "@/lib/server/seen";
import { db } from "@/lib/server/supabase";
import type { DefaultSplit } from "@/lib/types";

export const PATCH = mutation(async (body, _ctx, { group, member }) => {
  const update: Record<string, unknown> = {};
  const changes: string[] = [];

  if (body.group_name !== undefined) {
    update.name = str(body.group_name, "Group name", { max: 80 });
    changes.push(`renamed the group to “${update.name}”`);
  }
  if (body.currency !== undefined) {
    if (typeof body.currency !== "string" || !CURRENCIES.includes(body.currency)) throw new HttpError(400, "Unsupported currency.");
    update.currency = body.currency;
    changes.push(`set the currency to ${body.currency}`);
  }
  if (body.simplify_debts !== undefined) {
    if (typeof body.simplify_debts !== "boolean") throw new HttpError(400, "simplify_debts must be true or false.");
    update.simplify_debts = body.simplify_debts;
    changes.push(`turned ${body.simplify_debts ? "on" : "off"} simplify debts`);
  }
  const split = (s: DefaultSplit) => describeSplit(s, (id) => group.members.get(id)?.name ?? "someone");
  /** Someone wants to clear what's cleared already, maybe by someone else. That's fine, and there's nothing to do. */
  const isCleared = body.default_split === null && group.defaultSplit === null;
  if (body.default_split !== undefined && body.seen !== undefined && !isCleared && !isDeepStrictEqual(body.seen, group.defaultSplit)) {
    const next = body.default_split === null ? "Clear it again to do that anyway." : undefined;
    throw changedSince(`Now it's ${group.defaultSplit ? split(group.defaultSplit) : "equally between everyone"}.`, group.defaultSplit, next);
  }
  if (body.default_split === null && !isCleared) {
    update.default_split = null;
    changes.push("cleared the default split");
  } else if (body.default_split !== undefined && !isCleared) {
    const usual = readDefaultSplit(body.default_split, group.members);
    update.default_split = usual;
    changes.push(`set the default split to ${split(usual)}`);
  }
  if (changes.length === 0) return { ok: true };

  update.updated_at = new Date().toISOString();
  const result = await db().from("groups").update(update).eq("id", group.id);
  // See keep_currency in the database.
  if (result.error?.code === "RATE2")
    throw new HttpError(
      409,
      `This group has expenses that were paid in another currency, with an exchange rate into ${group.settings.currency}. Those rates would be wrong, so its currency can't be changed. Deleted ones count too, because they can be restored.`,
    );
  check(result);
  const message = changes.join(", ");
  await logActivity(group.id, member.name, { kind: "settings_updated", message: message[0].toUpperCase() + message.slice(1) });
});
