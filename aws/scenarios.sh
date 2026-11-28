#!/usr/bin/env bash
# フェーズ D の攻撃のシナリオ（画面の 8 と 24 を除く）を、AWS の中の 1 つのタスクで回す（aws/scenarios.yaml）。実行すると費用が出る。
# 回すテストは、2 つめの引数で選ぶ。d1 は D1 の 14 件（D1-b-2）、d2 は D2 の 11 件。既定は d1。
# 前提: GEKKO13_SCENARIOS=true aws/deploy.sh で、プローブの SPIRE の登録を作り、aws/scale.sh up でメインフローを起動してあること。
# 使い方:
#   aws/scenarios.sh up [d1|d2]       プローブのイメージを作って送り、スタックを作るか更新する（毎回 RunId を変え、新しいタスクが 1 回回す）
#   aws/scenarios.sh results [d1|d2]  いまのタスクの記録を待って、local/run/scenarios/<d1|d2>-aws.jsonl に写す（local/down.sh で消えるので、先に写す）
#   aws/scenarios.sh down      スタックを消す（消すのは持ち主に確かめてから。そのあと GEKKO13_SCENARIOS なしで deploy.sh を回すと、登録が消える）
# 役のタスクは、テンプレートの DesiredCount（1）で起き、スタックを消すと止まる。スクリプトでタスク数を変えない。
set -euo pipefail
cd "$(dirname "$0")/.."
MODE=${1:?up、results、down のどれかを渡す}
SUITE=${2:-d1}
case $SUITE in d1 | d2) ;; *) echo "回す試験は d1 か d2: $SUITE" >&2; exit 2 ;; esac
# shellcheck source=aws/lib.sh
. aws/lib.sh
STACK=$PREFIX-scenarios
# runtime のステージに spire-server の CLI を写すので、aws/deploy.sh と版を揃える
SPIRE=1.15.3
dualstack() { sed -E 's/\.dkr\.ecr\.([a-z0-9-]+)\.amazonaws\.com/.dkr-ecr.\1.on.aws/' <<<"$1"; }
CLUSTER=$(out "$PREFIX-ecs" ClusterName)
LOG_GROUP=$(out "$PREFIX-ecs" LogGroupName)

current_task() {
  aws ecs list-tasks --region "$REGION" --cluster "$CLUSTER" --service-name scenarios --query 'taskArns[0]' --output text | sed 's|.*/||'
}

case $MODE in
up)
  # 前提を確かめる。崩れていれば、何も作らずに止める
  [ "$(param_of "$PREFIX-ecs" ScenarioRoles)" = true ] || { echo "確かめの役の登録がない。先に GEKKO13_SCENARIOS=true aws/deploy.sh を回す" >&2; exit 1; }
  [ "$(running_of "$PREFIX-flow")" = true ] || { echo "主の流れが起きていない。先に aws/scale.sh up を回す" >&2; exit 1; }
  check_ready "$PREFIX-ecs" "$PREFIX-apps" "$PREFIX-flow"
  # メインフローのサービスがどれも 2 タスクで動いているか（プローブのサービスは 1 タスクなので、数えない）
  BAD=$(service_counts "$CLUSTER" | awk '$1!="scenarios" && ($2<2 || $3!=$2)')
  [ -z "$BAD" ] || { printf '主の流れのタスク数がそろっていない（名前 希望 実行中 待機中）:\n%s\n' "$BAD" >&2; exit 1; }
  # イメージのタグは、材料のコミットした中身から作る（scripts/image-tag.sh）。材料に未コミットの変更があれば止まる
  TAG=$(scripts/image-tag.sh "SPIRE=$SPIRE" Dockerfile .dockerignore package.json package-lock.json tsconfig.json vitest.scenarios.config.ts test/scenarios)-scenarios
  APP_REPO=$(out "$PREFIX-registry" AppRepositoryUri)
  aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "${APP_REPO%%/*}" >/dev/null
  docker buildx imagetools inspect "$APP_REPO:$TAG" >/dev/null 2>&1 ||
    docker buildx build --platform linux/arm64 --build-arg "SPIRE=$SPIRE" --label "org.opencontainers.image.revision=$(git rev-parse HEAD)" \
      -f Dockerfile --target scenarios -t "$APP_REPO:$TAG" --push .
  # helper-config のイメージ、spiffe-helper、入口の名前は、いま動いているメインフローのものをそのまま使う
  aws cloudformation deploy --region "$REGION" --no-fail-on-empty-changeset --stack-name "$STACK" --template-file aws/scenarios.yaml --parameter-overrides \
    "ClusterName=$CLUSTER" \
    "CapacityProviderName=$(out "$PREFIX-ecs" CapacityProviderName)" \
    "ExecutionRoleArn=$(out "$PREFIX-ecs" ExecutionRoleArn)" \
    "LogGroupName=$LOG_GROUP" \
    "AppImage=$(param_of "$PREFIX-flow" AppImage)" \
    "SpiffeHelperImage=$(param_of "$PREFIX-flow" SpiffeHelperImage)" \
    "RpId=$(param_of "$PREFIX-flow" RpId)" \
    "ScenariosImage=$(dualstack "$APP_REPO"):$TAG" \
    "Suite=$SUITE" \
    "RunId=$(date -u +%Y%m%dT%H%M%SZ)"
  echo "確かめの役のタスクを起こした（$SUITE）。記録は aws/scenarios.sh results $SUITE で写す"
  ;;
results)
  TASK=$(current_task)
  [ -n "$TASK" ] && [ "$TASK" != None ] || { echo "確かめの役のタスクがない" >&2; exit 1; }
  STREAM=scenarios/runner/$TASK
  OUT=local/run/scenarios/$SUITE-aws.jsonl
  mkdir -p "$(dirname "$OUT")"
  # 終わりの行（SCENARIO_DONE）が出るまで、最大 20 分待つ
  for _ in $(seq 1 120); do
    LINES=$(aws logs filter-log-events --region "$REGION" --log-group-name "$LOG_GROUP" --log-stream-names "$STREAM" \
      --filter-pattern '"SCENARIO_"' --query 'events[].message' --output text 2>/dev/null | tr '\t' '\n' || true)
    if grep -q '^SCENARIO_DONE' <<<"$LINES"; then
      # 別のテストを回したタスクの記録を、取り違えて写さない
      grep -q "^SCENARIO_START .*suite=$SUITE " <<<"$LINES" || { echo "いまのタスクは $SUITE を回していない" >&2; grep '^SCENARIO_START' <<<"$LINES" >&2; exit 1; }
      sed -n 's/^SCENARIO_RECORD //p' <<<"$LINES" >"$OUT"
      grep '^SCENARIO_START\|^SCENARIO_DONE' <<<"$LINES"
      echo "記録 $(grep -c . "$OUT") 件を $OUT に写した（タスク $TASK）"
      exit 0
    fi
    sleep 10
  done
  echo "20 分待っても終わらない。ログストリーム $STREAM を見る" >&2
  exit 1
  ;;
down)
  aws cloudformation delete-stack --region "$REGION" --stack-name "$STACK"
  aws cloudformation wait stack-delete-complete --region "$REGION" --stack-name "$STACK"
  echo "確かめの役のスタックを消した。登録を消すには、GEKKO13_SCENARIOS なしで aws/deploy.sh を回す"
  ;;
*)
  echo "up、results、down のどれかを渡す: $MODE" >&2
  exit 2
  ;;
esac
