import "server-only";
import { groupDebts } from "../balances";
import { formatMoney } from "../money";
import type { Viewer } from "./auth";
import { check, HttpError } from "./http";
import { pushKeys, pushTargets, sendAll } from "./push";
import { isUuid } from "./rows";
import { catchUp } from "./schedule";
import { loadLedger } from "./state";
import { db } from "./supabase";

/** Remind someone that they owe money. How much is worked out here, the way the Balances tab shows it. */
export async function remind(memberId: unknown, viewer: Viewer) {
  const { group, member } = viewer;
  if (!pushKeys()) throw new HttpError(404, "Notifications aren't set up for this app.");
  const to = isUuid(memberId) ? group.members.get(memberId) : undefined;
  if (!to || to.archived) throw new HttpError(404, "They're not in the group.");
  if (to.id === member.id) throw new HttpError(400, "You can't remind yourself.");

  await catchUp(viewer);
  const { expenses, payments } = await loadLedger(group.id);
  const { debts } = groupDebts([...group.members.keys()], expenses, payments, group.settings.simplify_debts);
  const owed = debts.filter((d) => d.from === to.id);
  const toMe = owed.find((d) => d.to === member.id);
  if (owed.length === 0) throw new HttpError(409, `${to.name} doesn't owe anything.`);
  const money = formatMoney(toMe?.amount ?? owed.reduce((sum, d) => sum + d.amount, 0), group.settings.currency);

  const targets = await pushTargets(group.id, [to.id]);
  if (targets.length === 0) throw new HttpError(409, `${to.name} hasn't turned on notifications for this group, so a reminder can't reach them here.`);
  const pair = { group_id: group.id, from_member: member.id, to_member: to.id };
  const allowed = check(await db().rpc("claim_reminder", { p_group_id: group.id, p_from: member.id, p_to: to.id })) as boolean;
  if (!allowed) throw new HttpError(429, `You already reminded ${to.name} in the last 24 hours.`);

  const outcomes = await sendAll(targets, () => ({
    title: group.settings.group_name,
    body: `${member.name} reminds you: you owe ${toMe ? "them " : ""}${money}.`,
    url: `/groups/${group.id}#balances`,
    tag: `reminder-${member.id}`,
  }));
  if (outcomes.includes("sent")) return;
  // It may have arrived all the same, so it counts.
  if (outcomes.includes("unknown")) throw new HttpError(502, `The reminder may not have reached ${to.name}. You can send another one in 24 hours.`);
  // It didn't reach them, so it doesn't count.
  check(await db().from("reminders").delete().match(pair));
  throw new HttpError(502, `The reminder couldn't be sent. ${to.name} may have to turn notifications on again.`);
}
