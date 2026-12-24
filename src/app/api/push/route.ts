import { errorResponse, json, readBody, requireUser } from "@/lib/server/http";
import { pushStatus, subscribe, unsubscribe } from "@/lib/server/push";

/** Whether notifications are on in this browser. A POST, because the address in the body shouldn't be in a URL. */
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    return json(await pushStatus((await readBody(req)).endpoint, user));
  } catch (err) {
    return errorResponse(err);
  }
}

/** Turn them on in this browser, for this account only. */
export async function PUT(req: Request) {
  try {
    const user = await requireUser();
    await subscribe(await readBody(req), user);
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: Request) {
  try {
    await requireUser();
    await unsubscribe((await readBody(req)).endpoint);
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
