import { accountKey, publicAccount } from "@/lib/server/auth";
import { errorResponse, json, readBody, requireUser } from "@/lib/server/http";
import { openInvite } from "@/lib/server/join";
import type { InviteDetails } from "@/lib/types";

/** Step 1 of joining: open the invite and list members nobody has claimed yet. */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const { group, members, own } = await openInvite((await readBody(req)).code, user);
    const viewer = { ...publicAccount(user), account: accountKey(user) };
    const details: InviteDetails = !own
      ? {
          status: "open",
          group_name: group.name,
          viewer,
          members: members.filter((m) => !m.auth_user_id && !m.archived).map(({ id, name, color }) => ({ id, name, color })),
        }
      : own.archived
        ? { status: "removed", group_name: group.name, viewer }
        : { status: "member", group_id: group.id };
    return json(details);
  } catch (err) {
    return errorResponse(err);
  }
}
