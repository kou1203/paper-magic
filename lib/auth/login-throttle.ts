import { createHash } from "node:crypto";

/**
 * The key the database counts attempts under: SHA-256 hex of the trimmed,
 * lower-cased address, so the table never holds an email and `A@x.com` and
 * `a@x.com` share one counter. The limits themselves (5 attempts per 15
 * minutes, then a 15 minute lock) live in the `login_throttle` migrations.
 */
export function loginThrottleKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Arguments for the throttle functions, or null when LOGIN_THROTTLE_SECRET is
 * not set (the throttle is then off). The secret is what stops anyone with the
 * public anon key from calling the functions directly to lock other accounts.
 */
export function throttleCredentials(email: string): { p_key: string; p_secret: string } | null {
  const secret = process.env.LOGIN_THROTTLE_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === "production") console.error("[login-throttle] LOGIN_THROTTLE_SECRET is not set: sign-in attempts are not limited");
    return null;
  }
  return { p_key: loginThrottleKey(email), p_secret: secret };
}

/** "N分", rounded up to whole minutes. */
export function formatLockWait(seconds: number): string {
  return `${Math.max(1, Math.ceil(seconds / 60))}分`;
}

export function lockedMessage(seconds: number): string {
  return `ログインに続けて失敗したため、このメールアドレスでは一時的に試行できません。約${formatLockWait(seconds)}後にもう一度お試しください。`;
}
