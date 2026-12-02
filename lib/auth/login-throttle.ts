import { createHash } from "node:crypto";

/** Matches the limits in the `login_throttle` migration (the database is the source of truth). */
export const MAX_LOGIN_FAILURES = 5;

/**
 * The key the database counts failures under: SHA-256 hex of the trimmed,
 * lower-cased address, so the table never holds an email and `A@x.com` and
 * `a@x.com` share one counter.
 */
export function loginThrottleKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/** "しばらく" text for a lock of `seconds`, rounded up to whole minutes. */
export function formatLockWait(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `${minutes}分`;
}

export function lockedMessage(seconds: number): string {
  return `ログインに続けて失敗したため、このメールアドレスでは一時的に試行できません。約${formatLockWait(seconds)}後にもう一度お試しください。`;
}
