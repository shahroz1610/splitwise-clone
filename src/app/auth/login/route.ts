import { NextResponse } from "next/server";
import { safeNextPath } from "@/lib/next-path";
import { authClient } from "@/lib/server/auth";
import { rememberNext } from "@/lib/server/next-cookie";

/** Start Google sign-in, returning to `?next=` afterwards. The PKCE verifier is stored in a cookie by the Supabase client. */
export async function GET(request: Request) {
  const { origin, searchParams } = new URL(request.url);
  const next = safeNextPath(searchParams.get("next"));
  await rememberNext(next);
  const supabase = await authClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}/auth/callback`, skipBrowserRedirect: true, queryParams: { prompt: "select_account" } },
  });
  if (error || !data.url) {
    return NextResponse.redirect(`${origin}${next}?auth_error=${encodeURIComponent(error?.message ?? "Could not start sign-in")}`);
  }
  return NextResponse.redirect(data.url);
}
