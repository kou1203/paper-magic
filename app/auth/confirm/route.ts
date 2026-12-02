import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { LOGIN_PATH, safeNextPath } from "@/lib/auth/paths";
import { createClient } from "@/lib/supabase/server";

/** The email types this route accepts (sign-up confirmation and the like). */
const OTP_TYPES: readonly EmailOtpType[] = ["signup", "email", "recovery", "invite", "magiclink", "email_change"];

function parseOtpType(value: string | null): EmailOtpType | null {
  return OTP_TYPES.find((type) => type === value) ?? null;
}

/**
 * Landing point for the link in Supabase auth emails (`token_hash` flow).
 * Unlike the PKCE `code` flow (/auth/callback), verifying a token hash needs
 * no cookie from the browser that signed up, so the link works when it is
 * opened on another device.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash");
  const type = parseOtpType(searchParams.get("type"));
  const next = safeNextPath(searchParams.get("next"));

  if (tokenHash && type) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) {
      return NextResponse.redirect(new URL(next, request.url));
    }
  }

  const failed = new URL(LOGIN_PATH, request.url);
  failed.searchParams.set("error", "link");
  return NextResponse.redirect(failed);
}
