// 入口のリバースプロキシ（フェーズ D の D0-b）を起動する。Web Functions は、環境変数 AWS_LAMBDA_HTTP_ENDPOINT（host:port）で待ち受けさせる。
// - ROUTES: 振り分け。例 "/login=keycloak,/=customer-app"
// - NAMESPACE: 転送先の SRV を引く名前空間。例 "svc.gekko13.internal"
// - PUBLIC_ORIGIN: 入口の公開の origin。転送先に X-Forwarded-* で渡す。例 "https://dXXXX.cloudfront.net"
// - UPSTREAM_TIMEOUT_MS: 転送先が黙っている間を待つ上限（既定 25 秒）。CONNECT_TIMEOUT_MS: 転送先につなぐのを待つ上限（既定 2 秒）
// - TRACE_SERVICE: トレースの collector のサービスの名前。あれば、スパンを送る（ステップ T）。例 "otel-collector"
// - STATIC_TARGETS: ローカルの確かめ用。あれば SRV を引かずに、この転送先へ送る。例 "keycloak=127.0.0.1:8180,customer-app=127.0.0.1:8080"
import { createServer } from "node:http";
import { createProxy, parseRoutes, srvResolver, staticResolver } from "./proxy.ts";
import { collectorSender, createTracer } from "./trace.ts";

const log = (o: object) => console.log(JSON.stringify({ at: new Date().toISOString(), svc: "entry", ...o }));

const endpoint = process.env.AWS_LAMBDA_HTTP_ENDPOINT ?? "127.0.0.1:3000";
const i = endpoint.lastIndexOf(":");
const host = endpoint.slice(0, i);
const port = Number(endpoint.slice(i + 1));

const routes = parseRoutes(process.env.ROUTES ?? "/login=keycloak,/=customer-app");
const resolver = process.env.STATIC_TARGETS
  ? staticResolver(process.env.STATIC_TARGETS)
  : srvResolver(process.env.NAMESPACE ?? "svc.gekko13.internal", Number(process.env.SRV_CACHE_MS ?? 10_000));

const handle = createProxy({
  routes,
  resolver,
  timeoutMs: Number(process.env.UPSTREAM_TIMEOUT_MS ?? 25_000),
  connectTimeoutMs: Number(process.env.CONNECT_TIMEOUT_MS ?? 2_000),
  maxBodyBytes: Number(process.env.MAX_BODY_BYTES ?? 6 * 1024 * 1024),
  maxAttempts: 3,
  log,
  publicOrigin: process.env.PUBLIC_ORIGIN || undefined,
  ...(process.env.TRACE_SERVICE ? { tracer: createTracer(collectorSender(process.env.TRACE_SERVICE, resolver)) } : {}),
});

createServer((req, res) => {
  handle(req, res).catch((e) => {
    log({ ev: "error", error: String(e) });
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" }).end("internal error");
    else res.destroy();
  });
}).listen(port, host, () => log({ ev: "listening", endpoint, routes }));
