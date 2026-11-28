// フェーズ D の攻撃のシナリオ（D1 の d1.test.ts、D2 の d2.test.ts）が共通に使う、シナリオの型と補助。gekko_11 の test/cluster/scenarios.test.ts から写して直した。
// gekko_13 は防御を外す版を持たないので、各シナリオで「防御が全てあれば、被害は出ない」だけを確かめる（持ち主の決定、2026-11-27）。
// あわせて、攻撃に返った応答（状態と誤りの文）を記録する。どの防御で止まったかは、その応答と各サービスのログから読み、findings に書く。
// 記録は SCENARIO_OUT（既定 local/run/scenarios/<時刻>.jsonl）に 1 件 1 行で書く。
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { applyArgs, contractsOf, Customer, mcpCall, offerFor, TERMS, type Json, type Offer, type Submission } from "./world.ts";

export const OUT = process.env.SCENARIO_OUT ?? `local/run/scenarios/${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
mkdirSync(dirname(OUT), { recursive: true });

/** 正規の経路（営業 AI エージェント → 事務サービス → 保険会社のシステム）を通った契約の経由。 */
const FULL_ROUTE = ["insurer-mcp", "sales-agent"];

// ---- 顧客（トークンの期限の前に、受け取り直す） ----
const cache = new Map<string, { at: number; c: Customer }>();
export async function customer(user: string, terms: unknown = TERMS): Promise<Customer> {
  const key = `${user}:${JSON.stringify(terms)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 200_000) return hit.c;
  const c = await new Customer(user).setup(terms);
  cache.set(key, { at: Date.now(), c });
  return c;
}

/** 攻撃に返った応答を、記録に残せる形に縮める（トークンと署名は残さない）。 */
function summary(r: unknown): Json {
  if (!r || typeof r !== "object") return { value: String(r) };
  const o = r as Json;
  const body = typeof o.body === "string" ? o.body.slice(0, 300) : JSON.stringify(o.body ?? o).slice(0, 300);
  return { status: o.status, isError: o.isError, body: body.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, "<token>") };
}

/** 1 件の記録を書く（画面のシナリオも同じ形で書く）。 */
export const record = (entry: Json) => appendFileSync(OUT, `${JSON.stringify({ ...entry, at: new Date().toISOString() })}\n`);

// ---- シナリオの型 ----
// defenses: シナリオの表（docs/knowledge/scenarios.md）の「止める防御」（どれか 1 つでもあれば被害が出ない）。記録のために持つ。
// note: 判定の裏づけになる値（応答のほかに残すもの）。トークンそのものは入れない。
export function scenario<C>(
  n: number,
  title: string,
  s: { defenses: string[]; prepare: () => Promise<C>; attack: (c: C) => Promise<unknown>; harmed: (c: C) => Promise<boolean>; note?: (c: C) => Json },
) {
  describe(`${n}. ${title}`, () => {
    it("防御が全てあれば、被害は出ない", async () => {
      const c = await s.prepare();
      let response: unknown;
      // 途中で拒否されても、被害の有無で判定する
      try {
        response = await s.attack(c);
      } catch (e) {
        response = { error: (e as Error).message };
      }
      const harmed = await s.harmed(c);
      record({ n, title, defenses: s.defenses, harmed, response: summary(response), ...(s.note ? { note: s.note(c) } : {}) });
      expect(harmed).toBe(false);
    });
  });
}

// ---- 補助 ----
export const submitViaMcp = async (token: string, s: Submission, extras?: Json) => mcpCall(token, "submit_application", applyArgs(s, extras));
export const unsigned = (s: Submission): Submission => ({ ...s, assertion: null, intentAssertion: null });
export const planOf = (offer: Offer, id: string) => offer.offerSet.plans.find((p) => p.id === id)!;
export const decode = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Json;
export const recorded = async (nonce: string, pred: (c: Json) => boolean = () => true) => (await contractsOf(nonce)).some(pred);
export const offRoute = (c: Json) => JSON.stringify(c.by) !== JSON.stringify(FULL_ROUTE);
export const signedFor = async () => {
  const alice = await customer("alice");
  const offer = await offerFor(alice);
  return { alice, offer, sub: alice.prepare(offer, "fixed-60") };
};
