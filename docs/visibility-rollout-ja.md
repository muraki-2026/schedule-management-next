# 公開範囲の導入・検証手順

> **2026-12-17 再レビュー：適用前に [最終差分レビュー](visibility-final-review-ja.md) を優先してください。** 以下の専用JWT手順は発行可能性未確認の条件付き設計です。SQLによるロール作成だけではキーは発行されません。通知の導入は停止し、読み取り専用プリフライトと資格情報方式の選定を先に行います。

通知ログ専用資格情報、承認済み5名の所属SQL、追加リリースゲートは [通知セキュリティレビュー](notification-security-review-ja.md) を併読してください。実DB未検証のため現時点で本番公開可能とは判定していません。

## 仕様
- 全員公開(public): 有効なログイン利用者。総務(soumu)・役員(executives): 該当所属者。個人(private): `created_by` の本人。担当者/旧 `owner_id` は権限に影響しません。
- 有効な「管理者」は全予定（個人を含む）を閲覧・編集・削除できます。所属は複数選択可。
- 見える予定は編集・削除も可能です。公開範囲を変更すると閲覧者が変わります。所属者にも変更権限がある運用であることを確認してください。
- 既存予定は public。既存の created_by は変更しません。作成者不明の既存予定を個人にすると一般利用者からは見えなくなります。管理者が確認してください。
- 月/週/日、今日/明日、担当者別、検索/一覧/CSV出力は同じ絞り込みを使用します。全解除では0件。CSV取込は public で作成されます。

## 安全な導入順序（本番実行は別途承認）
1. メンテナンス時間を取り、入口を停止。**旧 `/api/send-schedule-email` を先に遮断**し、旧デプロイ/プレビューのURLも確認。旧APIは認証なしで任意本文・宛先を送信できるため、DB移行だけでは塞がりません。メールキーを一時無効化する運用も可。DBバックアップと現行ポリシー一覧を保存。
2. 本番の複製ではなく、機密情報を含まないステージングで既存スキーマとメールマスタテーブルを準備。旧スキーマSQLの後に `supabase/schedule-visibility.sql`、続けて `supabase/schedule-notification-logging.sql` を実行。トランザクション単位・再実行可。未知の実行可能 SECURITY DEFINER があれば全体を中止する設計です。自動的に例外を削除せず関数本文・呼出権限をレビュー。
3. ステージングで下記RLS試験を実施。旧 schema/repair/feature/fix SQL は再実行しない（緩いポリシーが復活するため）。本番も同じ最終移行を実施。
4. 新アプリ/APIを同時配備。移行前の新アプリ/APIは fail closed。`NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`、サーバーのみ `RESEND_API_KEY`、`EMAIL_FROM`、専用の `SCHEDULE_LOG_WRITER_JWT` を設定（後述）。service-role は不要・使用禁止。旧版への単純ロールバック禁止。
5. 承認済み5名は `supabase/visibility-memberships-approved.sql` を別トランザクションで実行（後述）。以後は管理者ログイン→マスタ管理→「公開範囲の所属管理」で総務/役員を複数設定。アカウントの active、メールアドレスを実在の本人と照合。最後の管理者を無効化しない。
6. テスト用アドレスだけの許可済み通知試験を別途承認後に実施。確認後に入口を再開。既存タブを再読込。

## 管理者復旧
管理者がいない場合はSupabaseプロジェクトの正規管理者がSQL Editorで対象 auth.users のUUIDを確認し、トランザクション内で対応する user_profiles の role を「管理者」、active を true に変更する。メール文字列だけの曖昧な更新や公開RPCによる昇格は禁止。復旧前後の対象UUID/承認者を記録し、本人ログインで確認する。キーをブラウザー/リポジトリに貼らない。

## RLSテストマトリクス（未実施：必須リリースゲート）
隔離したSupabase/PostgresにA=一般、B=総務、C=役員、D=両所属、E=管理者、F=無効管理者を作り、B作成の各公開範囲予定を用意。以下は SELECT / UPDATE / DELETE の期待値です。DELETEは各ケースをrollbackすること。

|実行者|public|soumu|executives|private(B作成)|
|---|---|---|---|---|
|未認証|不可|不可|不可|不可|
|A|可|不可|不可|不可|
|B|可|可|不可|可|
|C|可|不可|可|不可|
|D|可|可|可|不可|
|E|可|可|可|可|
|F|不可|不可|不可|不可|

SQL Editorの所有者権限でSELECTしてもRLS試験にはなりません。各ケースは次の形式で authenticated に切替し、実際のfixture UUIDをセット。正常系はcommitせずrollback、エラー系は独立トランザクションまたはsavepointを使う。

```sql
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '実際のテストユーザーUUID', true);
select auth.uid();
select id, visibility, created_by from public.schedules;
-- 他者の個人予定では0行（UPDATE/DELETEもRETURNINGで0行を確認）
update public.schedules set memo='RLS test' where id='対象予定UUID' returning id;
-- DELETEケースは別トランザクションで同様に確認
rollback;
```

追加必須ケース:
- Aが soumu/executives を INSERT →拒否。private INSERT →成功、送った created_by が他者でも保存値はA。
- created_by UPDATE →例外。owner_id/assignee_id を自分に変更しても他者個人は取得不可。
- UPDATEで移動先の所属がないカテゴリ→拒否。所属解除/active=false後の新規APIリクエスト→不可。
- Aの自己role、active、email変更/プロフィールINSERT/所属INSERT・DELETE、メールマスタ更新→拒否。Eのみ管理可能。
- CSV大量取込でも同じRLS。RESTから直接アクセスしても同じ。匿名REST、取得ID推測、検索、全解除、CSV出力に他者個人が出ない。
- `schedule_email_logs` は管理者だけ読める。一般のINSERTを拒否。履歴には旧本文があるため予定アクセスへの追随では不十分。
- `pg_policies` を再取得し対象10テーブルに本移行以外の permissive policy が残っていないこと。公開ビュー/追加RPC/独自トリガーは実環境で別途監査（追跡SQLにはなし）。
- migrationを再実行しデータ/所属維持。途中失敗時に全変更rollback。

## 通知テスト
- Bearerなし/不正/期限切れ→401。無効プロフィール→403。見えないID→404。移行なし→503。
- 本文・件名・宛先アドレス・以前の予定・任意の追加キーをJSONに入れる→400。受理するJSONは `{ "scheduleId": "UUID" }` のみ。
- サーバーが保存済み予定と保存済み recipient/group IDを読み、activeな宛先マスタとactiveグループを展開。restrictedはactiveプロフィールの本人メールと一致し、そのプロフィールが予定を閲覧可能な場合のみ。管理者メールも可。publicのみ外部の有効マスタメール可。
- 不正アドレスの混入、無効グループ、所属のない宛先、無効プロフィール、所属解除後の送信を確認。対象外宛先は除外。全件除外は400。
- 変更※はDBトリガーが実際の直近保存差分キーを作成。変更前本文はメールに含めません。送信時本文は管理者限定のログに保存し、公開範囲変更後も一般利用者に開示しません。名前は現在のマスタ値。
- メール送信前に予定と宛先を再確認し変更時409。外部メールAPIとの原子的な権限同期は不可（最終確認直後の変更という極小競合は残る）。

## 検証結果と制限
- ローカル純粋関数/モックAPI/SQL静的回帰テスト29件成功。Windowsのnpmシムでテスト出力が得られなかったため、同じテストを `node --test tests/visibility.test.cjs tests/notification-logging.test.cjs` で直接実行。
- TypeScript noEmit成功。秘密環境ファイルをコピーしない独立ビルドディレクトリで Next 16.3.3 production build 成功。
- 既存 `npm run lint` は FlatCompat/現行eslint-config-nextの循環JSONエラーで起動不能。独立一時flat設定によるsrc lintはエラー0、既存箇所の警告3（effect依存、未使用props2）。設定自体は本変更では変更していません。
- 実DBでmigration/RLSは未実行。ブラウザー実機UI・実通知は未実施。これらを完了済みと扱わないでください。
- 永続ログをサーバー専用RPCで復元。送信前pending、受付成功sent、拒否error、応答不明unknown、送信前権限変更cancelledを保存。outboxワーカー、配信重複防止、レート制限は未実装。再送は重複送信になり得ます。途中409の場合、既に送信済み宛先があり得るため自動再送しないこと。
- 最終保存時の差分であり通知ごとの差分ではありません。複数編集をまとめた差分履歴はありません。
- 既存セッション画面の即時失効通知（realtime）はありません。DB/APIは毎回権限確認、画面は再取得で更新します。すでに閲覧/ダウンロードされたデータの回収は不可。
