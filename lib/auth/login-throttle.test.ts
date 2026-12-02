import { afterEach, describe, expect, it, vi } from "vitest";
import { formatLockWait, loginThrottleKey, lockedMessage, throttleCredentials } from "./login-throttle";

describe("loginThrottleKey", () => {
  it("is a 64-character hex digest", () => {
    expect(loginThrottleKey("a@example.com")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ignores case and surrounding spaces", () => {
    expect(loginThrottleKey("  A@Example.com ")).toBe(loginThrottleKey("a@example.com"));
  });

  it("differs per address", () => {
    expect(loginThrottleKey("a@example.com")).not.toBe(loginThrottleKey("b@example.com"));
  });

  it("does not contain the address", () => {
    expect(loginThrottleKey("a@example.com")).not.toContain("example");
  });
});

describe("formatLockWait", () => {
  it.each([
    [1, "1分"],
    [60, "1分"],
    [61, "2分"],
    [900, "15分"],
  ])("%i seconds → %s", (seconds, expected) => {
    expect(formatLockWait(seconds)).toBe(expected);
  });

  it("is used in the message", () => {
    expect(lockedMessage(900)).toContain("約15分後");
  });
});

describe("throttleCredentials", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is off without a secret", () => {
    vi.stubEnv("LOGIN_THROTTLE_SECRET", "");
    expect(throttleCredentials("a@example.com")).toBeNull();
  });

  it("carries the key and the secret", () => {
    vi.stubEnv("LOGIN_THROTTLE_SECRET", "s".repeat(32));
    expect(throttleCredentials("A@example.com")).toEqual({
      p_key: loginThrottleKey("a@example.com"),
      p_secret: "s".repeat(32),
    });
  });
});
