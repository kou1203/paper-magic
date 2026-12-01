import { loadEnvConfig } from "@next/env";
import { defineConfig, devices } from "@playwright/test";
import { AUTH_STATE_PATH } from "./e2e/support/test-user";

// Read .env.local the same way `next dev` does, so the test runner sees the
// test-user credentials (E2E_USER_EMAIL / E2E_USER_PASSWORD) too.
// `true` = development mode, the same files `next dev` reads (never .env.production*).
loadEnvConfig(process.cwd(), true);

const PORT = Number(process.env.E2E_PORT ?? 3100);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error(`E2E_PORT must be a port number, got "${process.env.E2E_PORT}"`);
}
/** Point at an already running app (e.g. a preview deploy) instead of starting `next dev`. */
const externalBaseURL = process.env.E2E_BASE_URL;
const baseURL = externalBaseURL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  // `next dev` compiles each route on first request; keep parallelism modest.
  workers: process.env.CI ? 1 : 2,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    // Signs in once and saves the session for the "authenticated" project.
    // No trace/video/screenshot: they would record the test user's password.
    {
      name: "setup",
      testMatch: /auth\.setup\.ts$/,
      use: { ...devices["Desktop Chrome"], trace: "off", video: "off", screenshot: "off" },
    },
    {
      name: "public",
      testDir: "./e2e/public",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "authenticated",
      testDir: "./e2e/app",
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], storageState: AUTH_STATE_PATH },
    },
  ],
  webServer: externalBaseURL
    ? undefined
    : {
        command: `npm run dev -- --port ${PORT}`,
        url: `${baseURL}/login`,
        // Off by default: with several worktrees, a server already on this port
        // may be serving another branch's code. To test a server you started
        // yourself, set E2E_BASE_URL instead (or E2E_REUSE_SERVER=1).
        reuseExistingServer: process.env.E2E_REUSE_SERVER === "1",
        timeout: 180_000,
        stdout: "ignore",
        stderr: "pipe",
      },
});
