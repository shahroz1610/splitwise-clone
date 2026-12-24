import { formatMoney } from "@/lib/money";
import { check, HttpError, logActivity, mutation } from "@/lib/server/http";
import { savePayment } from "@/lib/server/payment";
import { isUuid } from "@/lib/server/rows";
import { db } from "@/lib/server/supabase";

type Ctx = RouteContext<"/api/groups/[groupId]/payments/[id]">;

export const PATCH = mutation<Ctx>(async (body, ctx, viewer) => savePayment((await ctx.params).id, body, viewer));

export const DELETE = mutation<Ctx>(async (_body, ctx, { group, member }) => {
  const { id } = await ctx.params;
  if (!isUuid(id)) throw new HttpError(404, "Payment not found.");
  const row = check(await db().from("payments").delete().eq("group_id", group.id).eq("id", id).select("from_member, to_member, amount_cents").maybeSingle()) as {
    from_member: string;
    to_member: string;
    amount_cents: number;
  } | null;
  if (!row) throw new HttpError(404, "Payment not found.");

  const name = (memberId: string) => group.members.get(memberId)?.name ?? "?";
  await logActivity(group.id, member.name, {
    kind: "payment_deleted",
    message: `Deleted payment: ${name(row.from_member)} → ${name(row.to_member)} ${formatMoney(Number(row.amount_cents), group.settings.currency)}`,
    amount_cents: Number(row.amount_cents),
  });
});
