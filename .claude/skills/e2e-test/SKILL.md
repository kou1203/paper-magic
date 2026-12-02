---
name: e2e-test
description: Playwright で Next.js の画面を E2E テストする。「E2E テストを実行して」「画面のテストを回して」「Playwright で確認して」と頼まれたとき、画面やルーティング、認証まわりを変更して動作を確かめたいとき、新しい画面に E2E テストを追加したいとき、E2E テストの失敗を調べたいときに使う。
---

# E2E テスト（Playwright）

このリポジトリの Next.js アプリを Playwright で E2E テストする手順。設定は `playwright.config.ts`、テストは `e2e/` にある。

## 構成

| パス | 内容 |
| --- | --- |
| `playwright.config.ts` | `.env.local` の読み込み、`next dev` の自動起動（既定はポート 3100）、プロジェクト定義 |
| `e2e/public/` | 未ログインで確認できる画面（ログイン画面、認証リダイレクト、API の 401）。プロジェクト名は `public` |
| `e2e/auth.setup.ts` | テスト用アカウントでログインし、セッションを `playwright/.auth/user.json` に保存する（プロジェクト `setup`） |
| `e2e/app/` | ログイン後の画面。`setup` で保存したセッションを使う（プロジェクト `authenticated`） |
| `e2e/support/test-user.ts` | テスト用アカウントの環境変数の読み出し |
| `e2e/support/test-data.ts` | サンプルCSVの読み込み、DB の件数・合計の取得、テストが作ったデータ（実行ごとの `e2e-<id>-` で始まる名前のアップロード、その経費・原本）の片付け |
| `e2e/app/login-throttle.spec.ts` | ログイン試行の制限（KO-14）。実行ごとに一意の架空のメールアドレスで5回失敗→6回目が拒否され、ロック中もテスト用アカウントはログインできること、成功すると失敗の回数が戻ることを確かめる。`LOGIN_THROTTLE_SECRET` が `.env.local` に無いとスキップ。共有のテスト用アカウントは3回までしか失敗させず、前後でカウンタを戻す。本物のパスワードを入力するので、トレース・動画・スクリーンショットは切ってある。`auth.setup` の後に動かすため e2e/app に置き、保存済みのセッションは使わない |
| `e2e/app/reports.spec.ts` | レポート画面（/reports）。サンプルCSV 12ヶ月分を2022年に書き換えて（と前年の6月を2021年に）取り込み、通年・上半期・下半期の合計、勘定科目別合計の総和、前月比、前年同月比較、印刷表示を確かめる。2021・2022年の経費があると前提のチェックで失敗する。取り込みに1分ほどかかる |
| `e2e/app/review-screen.spec.ts` | 確認画面（/upload/review）。確認待ちのレシートを DB に直接作る（`seedPendingReceipts`）ので Claude API のキーは要らない。表示、不正入力、スキップ、修正して確定、破棄、アップロードの取込完了。2023年3月の日付を使うので、CSV取り込みのテストとは並列に動かせる。ただし確認待ちのキューはアカウント全体のため、**同じアカウントで確認画面のテストを2つ同時に動かさない**。確認待ちが既にあると前提のチェックで失敗する |
| `e2e/app/csv-import.spec.ts` | サンプルCSV（2024年6月）の取り込み。アップロード→履歴→経費明細→ダッシュボード→重複排除。前後でデータを片付ける。経費は同じアカウントの中で重複排除されるため、**同じテスト用アカウントで2つの実行を同時に動かさない**（worktree ごとにアカウントを分ける）。2024年6月の経費が既にあると、前提のチェックで失敗する |

テストファイルは `*.spec.ts` にする。`*.test.ts` は Vitest の単体テストが拾うので使わない。

## 1. 実行する場所を決める

- feature の作業中なら、その worktree（`../paper-magic-worktrees/<feature>`）の中で実行する。メインの作業ツリーで実行すると、別のブランチのコードをテストしてしまう。
- worktree には `node_modules` と `.env.local` が無いことがある。無ければ用意する。
  ```sh
  npm ci
  cp ../../paper-magic/.env.local .   # メインの作業ツリーからコピー
  ```

## 2. 前提を確認する

1. ブラウザ: 初回や Playwright を更新した後は Chromium を入れる。
   ```sh
   npx playwright install chromium
   ```
2. `.env.local`: `NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` が必要。値は表示しない。キーごとに値があるか（`<set>`）空か（`<empty>`）だけ確かめる。
   ```sh
   sed -E -e '/^#/d' -e 's/=.+$/=<set>/' -e 's/=$/=<empty>/' .env.local
   ```
3. ログイン後の画面もテストするなら、`.env.local` に `E2E_USER_EMAIL` と `E2E_USER_PASSWORD` を設定する。メール確認済みの既存アカウントを使う（テスト専用アカウントが望ましい）。未設定なら `setup` と `authenticated` はスキップされ、失敗にはならない。スキップされたことは結果の報告に必ず書く。認証情報を自分で作ったり推測したりせず、必要ならユーザーに設定を頼む。

## 3. 実行する

```sh
npm run test:e2e                              # すべて
npm run test:e2e -- --project=public          # 未ログインの画面だけ
npm run test:e2e -- --project=authenticated   # ログイン後の画面だけ（setup も自動で走る）
npm run test:e2e -- e2e/public/login.spec.ts  # ファイルを指定
npm run test:e2e -- -g "リダイレクト"          # テスト名で絞り込む
```

- `next dev` は Playwright が自動で起動・終了する。初回はルートのコンパイルで時間がかかる（タイムアウトは 3 分）。
- Bash ツールで実行するときは `timeout` を 400000 ms 程度にする。

### サーバーまわりのエラー

| 症状 | 原因と対処 |
| --- | --- |
| `http://localhost:3100 is already used` | 別の worktree などがそのポートを使っている。`E2E_PORT=3101 npm run test:e2e` のように空いているポートを指定する。並列に動く Claude ごとにポートを分ける |
| `Another next dev server is already running` | 同じディレクトリで `npm run dev` が動いている（Next.js は 1 ディレクトリ 1 台まで）。そのサーバーに向けて `E2E_BASE_URL=http://localhost:3000 npm run test:e2e` で実行するか、ユーザーに止めてよいか確認する |
| Supabase の環境変数のエラー | `.env.local` が無いか、キーが足りない。手順 2 を確認する |

`E2E_BASE_URL` を指定すると dev サーバーは起動せず、そのURLをテストする。Vercel のプレビュー環境も同じ方法でテストできる。ただし Deployment Protection が有効だと 401 のページが返る。また、テスト用アカウントは、そのデプロイが接続している Supabase に存在している必要がある。

自分で起動した dev サーバーを同じポートで使い回したいときだけ、`E2E_REUSE_SERVER=1` を付ける（既定はオフ。同じポートで別のブランチのサーバーが動いていると、そのコードをテストしてしまうため）。

## 4. 結果を読む・失敗を調べる

- 失敗したテストごとに `test-results/<テスト名>/` にスクリーンショット、動画、トレース、`error-context.md`（失敗時のページのアクセシビリティツリー）が残る。まず `error-context.md` とスクリーンショット（Read ツールで画像として読める）を見る。
- 操作の流れを追うときはトレースを使う。ユーザーにも案内できる。
  ```sh
  npx playwright show-trace test-results/<テスト名>/trace.zip
  npm run test:e2e:report   # HTML レポート（playwright-report/）
  ```
- 失敗の原因が「アプリのバグ」か「テストの期待値の誤り」かを切り分ける。アプリの実際の挙動をコード（`lib/auth/paths.ts`、`lib/supabase/proxy.ts` など）で確かめてから直す。テストを通すためだけに期待値を緩めない。アプリのバグだと判断したら、勝手に直さずユーザーに報告する。
- 不安定なテストは `--repeat-each=5` で再現を確かめる。
- `authenticated` の失敗時に残るトレースや動画には、テスト用アカウントのセッション（Cookie）が入る。`test-results/` と `playwright-report/` は外部に共有せず、CI の公開成果物にもしない（`setup` はパスワードが残らないよう、トレースなどを記録しない設定にしてある）。

報告には、通過・失敗・スキップの件数、失敗したテスト名と原因、スキップの理由を書く。`setup` が失敗すると `authenticated` は「did not run」になり、スキップとは別に数えられる。その件数と原因（認証情報の誤り、メール未確認など）も報告する。

## 5. テストを追加する

- 未ログインで確認できるものは `e2e/public/`、ログインが必要なものは `e2e/app/` に置く。`e2e/app/` のファイルは先頭に次を書き、認証情報が無いときにスキップさせる。
  ```ts
  import { SKIP_REASON, testUser } from "../support/test-user";
  test.skip(!testUser(), SKIP_REASON);
  ```
- 要素は `getByRole` / `getByLabel` / `getByText` で、画面に表示される日本語で探す。CSS クラス（Tailwind）には依存しない。
- 待ち時間は `waitForTimeout` ではなく、`expect(...).toBeVisible()` や `toHaveURL()` などの自動で待つアサーションで表す。
- クライアントの state だけを変えるクリック（タブの切り替えなど）は、ハイドレーション前だと無視される。`expect(async () => { click; expect(...) }).toPass()` でクリックとアサーションをまとめて再試行する（`e2e/public/login.spec.ts` の切り替えのテストを参照）。
- `@/` のパスエイリアスで `lib/` の定数（例: `NAV_ITEMS`）を読み込める。画面の文言と定数を二重に管理しない。
- テストはリモートの Supabase に接続する。データを作成・更新・削除するテストを書くときは、テスト専用アカウントで行い、作ったデータをテストの中で片付ける。複数の worktree が同じアカウントで並列にテストすることがあるので、作るデータには一意な接頭辞（例: `e2e-${Date.now()}`）を付け、他のテストのデータに触れないようにする。ログアウト（`signOut`）はセッションを失効させ、保存済みのセッションを使う他のテストを壊すので、ログイン後のテストの中では行わない。
- 新しい要素の探し方に迷ったら、`npx playwright codegen http://localhost:3100` で操作を記録するか、Playwright MCP（`mcp__playwright__browser_snapshot`）で画面のアクセシビリティツリーを確かめる。
- 追加したら対象のファイルだけ実行して通ることを確かめ、`npm run lint` と `npx tsc --noEmit` も通す。
