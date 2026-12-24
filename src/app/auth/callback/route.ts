import { NextResponse } from "next/server";
import { authClient } from "@/lib/server/auth";
import { takeNext } from "@/lib/server/next-cookie";

/** Google redirects back here (via Supabase) with a one-time code we swap for a session cookie. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const providerError = url.searchParams.get("error_description");
  const page = `${url.origin}${await takeNext()}`;
  if (!code) {
    return NextResponse.redirect(`${page}?auth_error=${encodeURIComponent(providerError ?? "Sign-in was cancelled")}`);
  }
  const supabase = await authClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) return NextResponse.redirect(`${page}?auth_error=${encodeURIComponent(error.message)}`);
  return NextResponse.redirect(page);
}
