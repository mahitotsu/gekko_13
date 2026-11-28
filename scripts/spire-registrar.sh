#!/bin/sh
# AWS: SPIRE server のタスクの中で動き、登録を作り、バンドルを EFS に書き続ける（aws/ecs.yaml の registrar）。
# 何度動かしても同じ結果になる。登録の手順を、ホストの数と配置から切り離すため、ホストではなくここで行う。
# agent は、ここで書いたバンドルを、最初に server を信じるために読む（trust_bundle_path）。
# 環境変数: SPIRE_SOCKET（server の管理用ソケット）、TRUST_DOMAIN、PREFIX、SVID_TTL、BUNDLE_DIR、SCENARIO_ROLES（任意。true でプローブの登録を作る）
set -eu
SOCK=${SPIRE_SOCKET:?}
TD=${TRUST_DOMAIN:?}
PREFIX=${PREFIX:?}
TTL=${SVID_TTL:?}
OUT=${BUNDLE_DIR:?}
NODE="spiffe://$TD/node/ecs"

srv() { spire-server "$@" -socketPath "$SOCK"; }

until srv healthcheck >/dev/null 2>&1; do sleep 2; done
echo "registrar: server is healthy"

# 同じ SPIFFE ID の登録があれば作らない。server は 2 タスクで、registrar も 2 つ同時に動く（フェーズ D の D1-a1）。
# 両方が「ない」と見てから作りに行くと、後の方は同じ登録で拒まれる。そのときは確かめ直し、あれば作れたとみなす
exists() { srv entry show -spiffeID "$1" | grep -q "Entry ID"; }
ensure() {
  id=$1
  shift
  if exists "$id"; then
    echo "registrar: exists $id"
  elif srv entry create -spiffeID "$id" "$@" >/dev/null 2>&1; then
    echo "registrar: created $id"
  elif exists "$id"; then
    echo "registrar: created by the other server $id"
  else
    echo "registrar: failed to create $id" >&2
    return 1
  fi
}

# ノード: タグ gekko13-role=ecs-host を持つインスタンスの agent。インスタンスがいくつでも、この 1 つで足りる
ensure "$NODE" -node -selector aws_iid:tag:gekko13-role:ecs-host
# auth は認可サーバー。ほかはフェーズ D の D1-a2 で載せる gekko_11 のサービス（第 1 部の bff、transfer、ledger の登録は Aurora に残るが、作らない）
for s in auth customer-app sales-agent insurer-mcp insurer-backend insurer-audit; do
  ensure "spiffe://$TD/svc/$s" -parentID "$NODE" -x509SVIDTTL "$TTL" \
    -selector "docker:label:com.amazonaws.ecs.task-definition-family:$PREFIX-$s" \
    -selector "docker:label:com.amazonaws.ecs.container-name:svid-helper"
done

# フェーズ D の D1-b-2 のプローブ（aws/scenarios.yaml）。1 つのタスク（ファミリー $PREFIX-scenarios）に、役ごとの svid-helper を並べる。
# 役の ID は、ファミリーとコンテナの名前の組で決める。乗っ取られたレプリカは本物と同じ SPIFFE ID を、攻撃者、運用の担当、監査の役は検証用の ID を持つ。
# SCENARIO_ROLES=true のときだけ作り、それ以外では、そのファミリーのセレクターを持つ登録を消す（検証のときだけ持つ。ecs のスタックの ScenarioRoles）。
# 本物の登録と同じ SPIFFE ID なので、有無は SPIFFE ID とセレクターの組で見る
FAMILY_SEL="docker:label:com.amazonaws.ecs.task-definition-family:$PREFIX-scenarios"
role_exists() { srv entry show -spiffeID "$1" -selector "$FAMILY_SEL" -selector "$2" -matchSelectorsOn exact | grep -q "Entry ID"; }
ensure_role() {
  id=$1
  sel="docker:label:com.amazonaws.ecs.container-name:svid-helper-$2"
  if role_exists "$id" "$sel"; then
    echo "registrar: exists $id ($2)"
  elif srv entry create -spiffeID "$id" -parentID "$NODE" -x509SVIDTTL "$TTL" -selector "$FAMILY_SEL" -selector "$sel" >/dev/null 2>&1; then
    echo "registrar: created $id ($2)"
  elif role_exists "$id" "$sel"; then
    echo "registrar: created by the other server $id ($2)"
  else
    echo "registrar: failed to create $id ($2)" >&2
    return 1
  fi
}
if [ "${SCENARIO_ROLES:-false}" = true ]; then
  # 役の名前と SPIFFE ID の最後の部分。world.ts の SELF と、aws/scenarios.yaml のコンテナの名前とそろえる
  for pair in customer-app:customer-app sales-agent:sales-agent mcp-1:insurer-mcp intruder:intruder operator:operator auditor:auditor; do
    ensure_role "spiffe://$TD/svc/${pair#*:}" "${pair%%:*}"
  done
else
  # もう 1 つの server の registrar が先に消したものは、消せなくてもよい
  for e in $(srv entry show -selector "$FAMILY_SEL" | sed -n 's/^Entry ID *: *//p'); do
    srv entry delete -entryID "$e" >/dev/null 2>&1 && echo "registrar: deleted scenario role entry $e" || true
  done
fi

# CA は入れ替わるので、バンドルを 60 秒ごとに書き直す。新しいインスタンスの agent が、いつ起きても今のバンドルを読めるように
while :; do
  if srv bundle show > "$OUT/bundle.crt.tmp" && ! cmp -s "$OUT/bundle.crt.tmp" "$OUT/bundle.crt" 2>/dev/null; then
    mv "$OUT/bundle.crt.tmp" "$OUT/bundle.crt"
    echo "registrar: bundle written"
  fi
  sleep 60
done
