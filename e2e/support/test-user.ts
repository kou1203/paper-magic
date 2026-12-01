import path from "node:path";

/** Where auth.setup.ts saves the signed-in session (gitignored). */
export const AUTH_STATE_PATH = path.join(__dirname, "..", "..", "playwright", ".auth", "user.json");

/**
 * Credentials of an existing, email-confirmed account used by the
 * "authenticated" tests. Set them in .env.local; when either is missing those
 * tests are skipped rather than failing.
 */
export function testUser(): { email: string; password: string } | null {
  const email = process.env.E2E_USER_EMAIL;
  const password = process.env.E2E_USER_PASSWORD;
  return email && password ? { email, password } : null;
}

export const SKIP_REASON = "E2E_USER_EMAIL / E2E_USER_PASSWORD が未設定のため、ログイン後の画面テストをスキップします";
