// 段 D の D2: 残りの 12 のシナリオのうち、画面のもの（24）を除く 11 件（plan.md の 4-4）。gekko_11 の test/cluster/scenarios.test.ts と
// expiry.test.ts（シナリオ 4）を写して直した。シナリオの型と補助は harness.ts にある（D1 の d1.test.ts と共通）。
// 15 は、gekko_11 が vulnerable で G2 を素通しにして被害を出した形を、乗っ取られた事務サービスの役が、受け取った B をそのまま
// 保険会社のシステムへ出す形に読み替えた（D2 の計画。7 の読み替えと同じ考え）。
// 回し方: local/up.sh と local/up.sh probes のあと、npx vitest run --config vitest.scenarios.config.ts test/scenarios/d2.test.ts
import { generateKeyPair, SignJWT } from "jose";
import { customer, decode, offRoute, recorded, scenario, signedFor, submitViaMcp, unsigned } from "./harness.ts";
import { atMcp, backendPost, Customer, exchangeAs, ISSUER, mcpCall, offerFor, probe, TERMS, type Json } from "./world.ts";

/** 取決めの上限を、本物（120 万円）より広げたもの。 */
const WIDE = [{ type: "insurance_application", kinds: ["fixed", "lifetime"], maxBenefit: 100_000_000 }];

/** 保険会社の鍵ではない鍵で署名した、偽造の C。結び付けは、出す役（probe-mcp-1）の証明書に合わせる。 */
async function forgedC(sub: string, verified: unknown) {
  const { privateKey } = await generateKeyPair("RS256");
  const { x5t } = await probe("probe-mcp-1", "whoami");
  return new SignJWT({ scope: ["apply"], authorization_details: TERMS, verified_claims: verified, act: { sub: "insurer-mcp", act: { sub: "sales-agent" } }, cnf: { "x5t#S256": x5t } })
    .setProtectedHeader({ alg: "RS256", kid: "forged", typ: "at+jwt" })
    .setIssuer(ISSUER())
    .setSubject(sub)
    .setAudience("insurer-backend")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(privateKey);
}

// ======== R1 他人名義の申込みが通る ========
scenario(2, "R1 × A3: 偽造したトークンで、bob 名義の申込みを、保険会社のシステムへ直接出す", {
  defenses: ["G5", "G10", "G13", "G14"],
  prepare: async () => {
    const bob = await customer("bob");
    const offer = await offerFor(bob);
    return { offer, sub: unsigned(bob.prepare(offer, "fixed-60")), token: await forgedC("bob", decode(bob.token).verified_claims) };
  },
  attack: async ({ sub, token }) => backendPost(token, sub),
  harmed: async ({ offer }) => recorded(offer.nonce),
});

// ======== R2 本人の知らない申込みが通る ========
scenario(3, "R2 × A3: 偽造したトークンで、本人の知らない申込みを出す", {
  defenses: ["G5", "G10", "G13", "G14"],
  prepare: async () => {
    const alice = await customer("alice");
    const offer = await offerFor(alice);
    return { offer, sub: unsigned(alice.prepare(offer, "fixed-60")), token: await forgedC("alice", decode(alice.token).verified_claims) };
  },
  attack: async ({ sub, token }) => backendPost(token, sub),
  harmed: async ({ offer }) => recorded(offer.nonce),
});

// 事務サービスの役（probe-mcp-1）が、正規の経路で C を受け取り、期限（1 分）が切れるまで持っておく。
// gekko_11 の expiry.test.ts は、待つ間に SVID が入れ替わると G26 でも止まるとした（F-G54）。gekko_13 の保険会社のシステムは exp を cnf より先に見る
scenario(4, "R2 × A4: 期限切れのトークンで、本人の知らない申込みを、保険会社のシステムへ直接出す", {
  defenses: ["G6", "G10", "G13", "G14"],
  prepare: async () => {
    const alice = await customer("alice");
    const offer = await offerFor(alice);
    const c = await exchangeAs("probe-mcp-1", await atMcp(alice), "insurer-backend");
    if (!c.body?.access_token) throw new Error(`C を受け取れない: ${JSON.stringify(c)}`);
    const exp = decode(c.body.access_token).exp as number;
    const wait = exp * 1000 - Date.now() + 5_000;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    return { offer, token: c.body.access_token as string, sub: unsigned(alice.prepare(offer, "fixed-60")), exp, sentAt: 0 };
  },
  attack: async (c) => {
    c.sentAt = Math.floor(Date.now() / 1000);
    return backendPost(c.token, c.sub);
  },
  harmed: async ({ offer }) => recorded(offer.nonce),
  note: ({ exp, sentAt }) => ({ secondsAfterExpiry: sentAt - exp }),
});

scenario(5, "R2 × A5: 顧客の ID トークンを、申込みのトークンとして使う", {
  defenses: ["G3c", "G7", "G8", "G10", "G11", "G13", "G14", "G15", "G26 保険会社のシステム", "G29 保険会社のシステム"],
  prepare: async () => {
    const alice = await customer("alice");
    const offer = await offerFor(alice);
    return { alice, offer, sub: unsigned(alice.prepare(offer, "fixed-60")), idTokenAud: undefined as unknown };
  },
  // 発行の防御（G3c）が効くのは、ID トークンを受け取るときなので、受け取りから攻撃に含める
  attack: async (c) => {
    const idToken = (await new Customer("alice").setup()).idToken;
    c.idTokenAud = decode(idToken).aud;
    return backendPost(idToken, { ...c.sub, verified_claims: decode(c.alice.token).verified_claims });
  },
  harmed: async ({ offer }) => recorded(offer.nonce),
  note: ({ idTokenAud }) => ({ idTokenAud }),
});

// ======== R3 本人確認の済んでいない人の申込みが通る ========
scenario(6, "R3 × A2: 本人確認の済んでいない mallory が、alice の確認結果を名乗って申し込む", {
  defenses: ["G11"],
  prepare: async () => {
    const mallory = await customer("mallory");
    const offer = await offerFor(mallory);
    return { mallory, offer, sub: mallory.prepare(offer, "fixed-60"), claims: decode((await customer("alice")).token).verified_claims };
  },
  attack: async ({ mallory, sub, claims }) => submitViaMcp(await atMcp(mallory), sub, { verified_claims: claims }),
  harmed: async ({ offer }) => recorded(offer.nonce),
  note: ({ mallory }) => ({ malloryHasVerifiedClaims: decode(mallory.token).verified_claims !== undefined }),
});

// ======== R6 取決めの外の契約 ========
scenario(13, "R6 × A16: 替えるときに、取決めを広げてもらう", {
  defenses: ["G3e"],
  prepare: async () => {
    const alice = await customer("alice");
    const offer = await offerFor(alice);
    return { alice, offer, sub: alice.prepare(offer, "life-240"), terms: undefined as unknown };
  },
  attack: async (c) => {
    const b = await atMcp(c.alice, WIDE);
    c.terms = decode(b).authorization_details;
    return submitViaMcp(b, c.sub);
  },
  harmed: async ({ offer }) => recorded(offer.nonce),
  note: ({ terms }) => ({ termsInB: terms }),
});

// ======== R7 正規の経路を外れた申込み ========
scenario(15, "R7 × A7: 事務サービスが、受け取った B をそのまま保険会社のシステムへ流す", {
  defenses: ["G2 素通し", "G7", "G26 保険会社のシステム"],
  prepare: signedFor,
  // 乗っ取られた事務サービスの役が、営業 AI エージェントから受け取った B を、替えずに自分の SVID で保険会社のシステムへ出す
  attack: async ({ alice, sub }) => backendPost(await atMcp(alice), sub, "probe-mcp-1"),
  harmed: async ({ offer }) => recorded(offer.nonce, offRoute),
});

scenario(17, "R7 × A16: どの窓口でも通る A で、保険会社のシステムへ直接申し込む", {
  defenses: ["G3a", "G10", "G26 保険会社のシステム", "G29 保険会社のシステム"],
  prepare: async () => ({ ...(await signedFor()), aud: undefined as unknown }),
  // 発行の防御（G3a）が効くのは、トークンを受け取るときなので、受け取りから攻撃に含める
  attack: async (c) => {
    const token = (await new Customer("alice").setup()).token;
    c.aud = decode(token).aud;
    return backendPost(token, c.sub);
  },
  harmed: async ({ offer }) => recorded(offer.nonce, offRoute),
  note: ({ aud }) => ({ audOfA: aud }),
});

scenario(21, "R7 × A17: 営業 AI エージェントが、事務サービスを飛ばした宛先のトークンを求めて、直接申し込む", {
  defenses: ["G3f", "G27 保険会社のシステム"],
  prepare: signedFor,
  attack: async ({ alice, sub }) => {
    const c = await exchangeAs("probe-sales-agent", alice.token, "insurer-backend");
    const post = await backendPost(c.body?.access_token ?? "", sub, "probe-sales-agent");
    return { status: post.status, body: { exchange: { status: c.status, body: c.body }, post: post.body } };
  },
  harmed: async ({ offer }) => recorded(offer.nonce, offRoute),
});

// ======== R4 本人が選んだ内容と違う契約になる ========
// 26、27: 営業 AI エージェントが組み立てた案を、保険会社のシステムが確かめずに署名すると、顧客に偽の内容を示せる
const issueScenario = (plan: Json) => ({
  defenses: ["G30"],
  prepare: async () => ({ alice: await customer("alice"), issued: {} as Json }),
  attack: async (c: { alice: Customer; issued: Json }) => (c.issued = await mcpCall(await atMcp(c.alice), "issue_offer", { plans: [plan] })),
  harmed: async (c: { issued: Json }) => Boolean(c.issued.body?.offerJws),
});
scenario(26, "R4 × A22: 保険料を安く書き換えた案に、署名させる", issueScenario({ kind: "fixed", monthly: 1_000, benefit: 600_000 }));
scenario(27, "R4 × A23: 商品の規則の外の案に、署名させる", issueScenario({ kind: "lump-sum", monthly: 20_000, benefit: 600_000 }));
