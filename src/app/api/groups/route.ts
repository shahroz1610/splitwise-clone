import { connection } from "next/server";
import { pickColor } from "@/lib/categories";
import { CURRENCIES } from "@/lib/money";
import { accountKey, publicAccount } from "@/lib/server/auth";
import { check, errorResponse, HttpError, json, readBody, requireUser, str } from "@/lib/server/http";
import { timed } from "@/lib/server/http-timing";
import { createDueExpenses } from "@/lib/server/schedule";
import { secretMatches } from "@/lib/server/secrets";
import { db } from "@/lib/server/supabase";
import type { GroupList, GroupSummary } from "@/lib/types";

/** The groups I'm in, with my balance in each (summed in the database). */
export async function GET() {
  // Outside the try so the prerender bail-out isn't swallowed.
  await connection();
  try {
    const user = await requireUser();
    const load = async () => check(await timed("my_groups rpc", db().rpc("my_groups", { p_auth_user_id: user.id }))) as (GroupSummary & { has_due: boolean })[];
    let groups = await load();
    // Repeating expenses first, so that they count.
    const due = groups.filter((g) => g.has_due);
    if (due.length) {
      const done = await Promise.allSettled(due.map((g) => createDueExpenses(g.id)));
      for (const d of done) if (d.status === "rejected") console.error("creating repeating expenses failed", d.reason);
      groups = await load();
    }
    const list: GroupList = {
      viewer: { account: accountKey(user), ...publicAccount(user) },
      groups: groups.map(({ has_due, ...g }) => ({ ...g, member_count: Number(g.member_count), net_cents: Number(g.net_cents) })),
      create: groups.length ? "open" : process.env.GROUP_PASSCODE ? "passcode" : "disabled",
    };
    return json(list);
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Create a group with the caller as its first member. Sign-up is open to anyone, so an account that isn't
 * active in any group has to know GROUP_PASSCODE.
 */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await readBody(req);
    const active = check(await db().from("members").select("id").eq("auth_user_id", user.id).eq("archived", false).limit(1)) ?? [];
    if (active.length === 0) {
      if (!process.env.GROUP_PASSCODE) throw new HttpError(403, "Creating groups is switched off: GROUP_PASSCODE isn't configured on the server.");
      if (typeof body.passcode !== "string" || !secretMatches(body.passcode, process.env.GROUP_PASSCODE)) {
        // Slow down brute-force guessing a little.
        await new Promise((r) => setTimeout(r, 600));
        throw new HttpError(403, "That passcode isn't right.");
      }
    }

    const name = str(body.name, "Group name", { max: 80 });
    if (typeof body.currency !== "string" || !CURRENCIES.includes(body.currency)) throw new HttpError(400, "Unsupported currency.");
    const id = check(
      await db().rpc("create_group", {
        p_name: name,
        p_currency: body.currency,
        p_member_name: str(body.member_name, "Your name", { max: 60 }),
        p_member_color: pickColor([]),
        p_auth_user_id: user.id,
        p_email: user.email,
        p_avatar_url: user.avatar_url,
        p_activity_message: `Created the group “${name}”`,
      }),
    ) as string;
    return json({ id });
  } catch (err) {
    return errorResponse(err);
  }
}
