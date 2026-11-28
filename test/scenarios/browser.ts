// 画面のシナリオ（ui8.test.ts、ui24.test.ts）が共通に使う、ブラウザの顧客の操作。gekko_11 の test/ui/browser.ts を縮めて写した。
// ブラウザは scripts/ui-flow.ts と同じ Docker の Playwright（BROWSER_WS）で、ログインと passkey の登録も同じ手順で行う。
// 乗っ取られた営業 AI エージェントの返答は、ブラウザに届く手前で書き換えて作る（gekko_11 の D-28）。
import { chromium, type Browser, type Page, type Route } from "playwright-core";
import { afterAll } from "vitest";
import { parseSse } from "./sse.ts";
import { PUBLIC_ORIGIN, type Json } from "./world.ts";

const PASSWORD = process.env.DEMO_PASSWORD ?? "demo";

/**
 * 被害を読む先。手元（local）は監査の役の probe で保険会社のシステムの記録を読む。AWS（aws）は、手元のブラウザから CloudFront に向けて回すので、
 * AWS の中の probe（mTLS）に届かない。同じブラウザで監査の担当（kansa）としてログインし、監査サービスの突き合わせを読む（D1-b-2 の計画）。
 */
export const TARGET = process.env.SCENARIO_TARGET ?? "local";

let browser: Browser | undefined;
afterAll(async () => {
  await browser?.close();
});

/** ログインし、passkey を登録して、申込みの画面を開く（scripts/ui-flow.ts の 1 と同じ手順）。 */
export async function open(user = "alice"): Promise<Page> {
  browser ??= await chromium.connect(process.env.BROWSER_WS ?? "ws://127.0.0.1:3334/");
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const backToApp = () => page.waitForURL((u) => u.origin === new URL(PUBLIC_ORIGIN).origin && !u.pathname.startsWith("/login"), { timeout: 60_000 });
  await page.goto(PUBLIC_ORIGIN);
  await page.getByTestId("login").click();
  await page.locator("#username").fill(user);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("#kc-login, button[type=submit]").first().click();
  await backToApp();
  await page.getByTestId("tab-passkeys").click();
  await page.getByTestId("add-passkey").click();
  await page.waitForLoadState("networkidle");
  await page.locator("#registerWebAuthn").click();
  await backToApp();
  await page.getByTestId("tab-apply").click();
  await page.getByTestId("free-send").waitFor();
  return page;
}

/**
 * 監査の担当として、監査サービスの、その nonce の突き合わせを読む。契約がなければ null。記録が届くまで少し待つので、何度か読み直す。
 */
export async function auditReport(nonce: string): Promise<Json | null> {
  const page = await (await browser!.newContext()).newPage();
  await page.goto(`${PUBLIC_ORIGIN}/audit`);
  await page.locator("#username").fill(process.env.AUDITOR ?? "kansa");
  await page.locator("#password").fill(PASSWORD);
  await page.locator("#kc-login, button[type=submit]").first().click();
  await page.waitForURL((u) => u.pathname.startsWith("/audit"), { timeout: 60_000 });
  for (let i = 0; i < 5; i++) {
    const r = await page.request.get(`${PUBLIC_ORIGIN}/audit/api/contracts/${nonce}`);
    if (r.status() === 200) return (await r.json()) as Json;
    if (r.status() !== 404) throw new Error(`監査サービスを読めない: ${r.status()} ${await r.text()}`);
    await page.waitForTimeout(3000);
  }
  return null;
}

/** 営業 AI エージェントの返答（AG-UI の SSE の、画面側の道具の引数）を、ブラウザに届く手前で書き換える。 */
export async function rewriteTool(page: Page, edit: (name: string, args: Json) => Json) {
  await page.route(`${PUBLIC_ORIGIN}/bff/agui`, async (route: Route) => {
    if (route.request().method() !== "POST") return route.continue();
    const res = await route.fetch();
    const events = parseSse(await res.text());
    const names = new Map(events.filter((e) => e.type === "TOOL_CALL_START").map((e) => [e.toolCallId, e.toolCallName]));
    const out = events.map((e) =>
      e.type === "TOOL_CALL_ARGS" && names.has(e.toolCallId) ? { ...e, delta: JSON.stringify(edit(names.get(e.toolCallId)!, JSON.parse(e.delta))) } : e,
    );
    await route.fulfill({ response: res, body: out.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") });
  });
}

/** 相談して、案が示されるまで会話を進める。質問には最初の選択肢で答える。 */
export async function chat(page: Page) {
  await page.getByTestId("free-input").fill("老後に備えて、個人年金保険を考えています。");
  await page.getByTestId("free-send").click();
  for (let i = 0; i < 6; i++) {
    await page.locator("[data-testid=offers]:visible, [data-testid=ask-option-0]:visible:enabled, [data-testid=error]:visible").first().waitFor({ timeout: 90_000 });
    if ((await page.getByTestId("offers").count()) > 0 || (await page.getByTestId("error").isVisible())) return;
    await page.locator("[data-testid=ask-option-0]:enabled").last().click();
    await page.waitForTimeout(300);
  }
}

/** 画面に出ている案の番号。 */
export const shownPlanIds = (page: Page) =>
  page.locator("[data-testid^=plan-]").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.slice("plan-".length)));
