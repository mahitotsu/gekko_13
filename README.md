# gekko_13

「AI による提案」と「人間による承認」を、当事者の自己申告に依らず第三者が確かめられる形にし、事後の監査に耐えさせる。その仕組みが、AWS の基盤の上で、台数や置き場所が変わっても成り立つかを確かめる検証。使わない間ほぼ費用をかけない作りは、検証するときの制約である。題材は、AI が年金保険のプランを組み立て、人間が選んで署名し、保険会社と契約する流れ。なぜこの検証が要るのかは [docs/purpose.md](docs/purpose.md) にある。

**読み手:** この検証に後から加わる開発者と、新しい会話の AI エージェント。AWS と OAuth の基礎は知っている前提。読むと、今どこまで確かめたかと、自分で回す方法が分かる。

## 答え
- **基盤（第 1 部）:** ECS on EC2 と SPIRE で、ワークロード ID と mTLS を、インスタンスの数と AZ に依らず作れた。事実は [事実の索引](docs/knowledge/README.md#事実の索引) の 1〜3 章。
- **仕組み（第 2 部。完成）:** 7 つのサービスを ECS に載せた。顧客のアプリ、営業 AI エージェント、事務サービス、保険会社のシステム、ログインサーバー、認可サーバー、監査サービスである。防御がすべてある状態で、27 のシナリオすべての手口が止まった（手元と AWS）。インスタンスを 1 台止めても、メインフローは照合と監査まで続いた。結論と信頼できる範囲は [report.md](docs/report.md)。
- **費用と待ち時間:** 使わない間は月約 0.7 ドル、動かす間は 1 時間約 0.2 ドル（どちらも請求からの推定）。0 から使えるまで 5〜7 分かかる。

## 読む順番
| 知りたいこと | 読む文書 |
|---|---|
| この検証が扱う問題と、価値と、言えないこと | [docs/purpose.md](docs/purpose.md) |
| 結論と、どこまで信じてよいか | [docs/report.md](docs/report.md) |
| 何を確かめ、何を合格とするか | [docs/plan.md](docs/plan.md) |
| 確かめた事実と、未確認の点 | [事実の索引](docs/knowledge/README.md#事実の索引)、[未確認の事項](docs/knowledge/unknowns.md) |
| なぜその作りにしたか | [判断の索引](docs/knowledge/README.md#判断の索引) |
| 要件、シナリオ、防御の番号の意味 | [docs/knowledge/scenarios.md](docs/knowledge/scenarios.md) |
| 手元と AWS での動かし方と後片付け | [docs/runbook.md](docs/runbook.md) |
| いつ何をしたか | [docs/log.md](docs/log.md) |
| 用語の意味 | [docs/glossary.md](docs/glossary.md) |

## 最短の使い方
前提: Node.js 24 以上、docker（buildx を含む）、openssl、AWS CLI v2。Java、Python、Go のテストとビルドは docker の中で回すので、手元に入れなくてよい。

```sh
npm ci
npm test
```

期待する結果: 型の検査と lint が通り、TypeScript のテストが `118 passed`、Python のテストが `28 passed`、Go のテストが `ok` になる。Java のテストは、イメージのビルドの中で回る。

メインフローを手元で通すときは、`local/up.sh` で全部のサービスを立て、Docker のブラウザで `node scripts/ui-flow.ts` を回す。AWS で作って動かす手順も含めて、[docs/runbook.md](docs/runbook.md) にある。

## 持ち主と、更新のきっかけ
- **持ち主:** このリポジトリの持ち主。質問はリポジトリの持ち主に送る。
- **更新のきっかけ:** シナリオか合格の基準を変えたら `docs/plan.md`、実機で何かを確かめたら `docs/knowledge/findings/` と `docs/log.md`、手順やスクリプトの使い方を変えたら `docs/runbook.md` を直す。
