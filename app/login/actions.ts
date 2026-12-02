"use server";

import { redirect } from "next/navigation";
import { parseCredentials, type Credentials } from "@/lib/auth/credentials";
import { lockedMessage, throttleCredentials } from "@/lib/auth/login-throttle";
import { safeNextPath } from "@/lib/auth/paths";
import { createClient } from "@/lib/supabase/server";

export type AuthFormState = {
  /** Message for the whole form, shown above the fields. */
  error?: string;
  /** Success notice, e.g. "check your email". */
  notice?: string;
  fieldErrors?: Partial<Record<keyof Credentials, string>>;
  /** Echoed back so the email field keeps its value after an error. */
  email?: string;
};

export async function signIn(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = parseCredentials(formData);
  const email = String(formData.get("email") ?? "");
  if (!parsed.ok) {
    return { fieldErrors: parsed.fieldErrors, email };
  }

  const supabase = await createClient();
  // Attempts are counted per account, because Supabase's own limit is per IP and
  // every visitor reaches it from this server's IP. One call reserves an attempt
  // before the password is checked, so parallel requests cannot all slip past.
  // Fails open: if the counter is unavailable, signing in still works.
  const throttle = throttleCredentials(parsed.data.email);
  if (throttle) {
    const begin = await supabase.rpc("login_begin_attempt", throttle);
    if (begin.error) console.error("[login-throttle] could not reserve an attempt", begin.error);
    else if (begin.data > 0) return { error: lockedMessage(begin.data), email };
  }

  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    // Same message for unknown email and wrong password, so accounts cannot be probed.
    if (error.code === "email_not_confirmed") {
      return { error: "メールアドレスの確認が済んでいません。届いたメールのリンクを開いてください。", email };
    }
    return { error: "メールアドレスまたはパスワードが正しくありません。", email };
  }

  if (throttle) {
    const done = await supabase.rpc("login_record_success", throttle);
    if (done.error) console.error("[login-throttle] could not clear the counter", done.error);
  }
  redirect(safeNextPath(formData.get("next")?.toString()));
}

export async function signUp(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = parseCredentials(formData);
  const email = String(formData.get("email") ?? "");
  if (!parsed.ok) {
    return { fieldErrors: parsed.fieldErrors, email };
  }

  const next = safeNextPath(formData.get("next")?.toString());

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    ...parsed.data,
    // The link in the email is built by the template (supabase/templates/confirmation.html).
  });
  if (error) {
    if (error.code === "weak_password") {
      return { fieldErrors: { password: "より推測されにくいパスワードを設定してください" }, email };
    }
    if (error.code === "over_email_send_rate_limit") {
      return { error: "確認メールの送信が混み合っています。しばらくしてからお試しください。", email };
    }
    return { error: "登録できませんでした。時間をおいてもう一度お試しください。", email };
  }

  // Email confirmation off: signed in right away.
  if (data.session) {
    redirect(next);
  }
  // Email confirmation on. Supabase answers the same way for an existing
  // address, so the message does not reveal whether one is registered.
  return {
    notice: "確認メールを送信しました。メール内のリンクを開くと登録が完了します。",
    email,
  };
}
