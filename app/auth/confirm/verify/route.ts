import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { LOGIN_PATH, safeNextPath } from "@/lib/auth/paths";
import { createClient } from "@/lib/supabase/server";

/** The email types this app sends: sign-up confirmation. Add others when their flows exist. */
const OTP_TYPES: readonly EmailOtpType[] = ["email", "signup"];

function parseOtpType(value: FormDataEntryValue | null): EmailOtpType | null {
  return OTP_TYPES.find((type) => type === value) ?? null;
}

function toLogin(request: NextRequest) {
  const failed = new URL(LOGIN_PATH, request.url);
  failed.searchParams.set("error", "link");
  // 303: the browser continues with GET after this POST.
  return NextResponse.redirect(failed, 303);
}

/**
 * Only our own confirm page may post here. Without this check any site could
 * auto-submit a form with the *attacker's* token and sign the visitor in to the
 * attacker's account (login CSRF), so receipts they upload would land there.
 */
function isSameSitePost(request: NextRequest): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return site === "same-origin";
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

/**
 * Verifies the email link's `token_hash` (see the page next to this route).
 * Unlike the PKCE `code` flow (/auth/callback) it needs no cookie from the
 * browser that signed up, so the link works when opened on another device.
 * It is a POST so that mail scanners that fetch links in advance cannot use up
 * the one-time token.
 */
export async function POST(request: NextRequest) {
  if (!isSameSitePost(request)) return toLogin(request);
  const form = await request.formData();
  const tokenHash = form.get("token_hash");
  const type = parseOtpType(form.get("type"));
  const next = safeNextPath(form.get("next")?.toString());

  if (typeof tokenHash !== "string" || tokenHash.length === 0 || !type) return toLogin(request);

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) return toLogin(request);
  return NextResponse.redirect(new URL(next, request.url), 303);
}
