import { describe, expect, it } from "vitest";
import { isRetryable } from "../src/index.ts";

// 応答が届く前に接続が切れたときだけ、リトライする（フェーズ D の D1-a3）
describe("リトライしてよい誤り", () => {
  const err = (code: string | undefined, message: string) => Object.assign(new Error(message), { code });

  it("接続が切れた、拒まれた、ハンドシェイクの前に切れたときは、リトライする", () => {
    expect(isRetryable(err("ECONNRESET", "read ECONNRESET"))).toBe(true);
    expect(isRetryable(err("ECONNREFUSED", "connect ECONNREFUSED"))).toBe(true);
    expect(isRetryable(err(undefined, "Client network socket disconnected before secure TLS connection was established"))).toBe(true);
  });

  it("相手の SPIFFE ID が違う、時間切れ、取りやめは、リトライしない", () => {
    expect(isRetryable(new Error("相手の SPIFFE ID が違う: spiffe://x/svc/y"))).toBe(false);
    expect(isRetryable(new Error("timeout"))).toBe(false);
    expect(isRetryable(new Error("aborted"))).toBe(false);
  });
});
