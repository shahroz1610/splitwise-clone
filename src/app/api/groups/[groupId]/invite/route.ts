import { check, mutation, query } from "@/lib/server/http";
import { db } from "@/lib/server/supabase";

export const GET = query(async ({ group }) => check(await db().from("groups").select("invite_code").eq("id", group.id).single()));

/** Replace the invite code. The old link stops working straight away. */
export const POST = mutation(async (_body, _ctx, { group, member }) => ({
  invite_code: check(await db().rpc("regenerate_invite", { p_group_id: group.id, p_actor_name: member.name })) as string,
}));
