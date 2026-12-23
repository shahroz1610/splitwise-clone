import { emailRoute, signUpWithPassword } from "@/lib/server/email-auth";
import { rememberNext } from "@/lib/server/next-cookie";

export const POST = emailRoute(async (body, req) => {
  // Only matters if the email template still has a confirmation link, which finishes at /auth/callback.
  await rememberNext(body.next);
  return signUpWithPassword(body.email, body.password, new URL(req.url).origin);
});
