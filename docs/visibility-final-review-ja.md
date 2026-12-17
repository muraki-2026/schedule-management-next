# 最終差分レビュー（2026-12-17）

## 判定：ローカル修正済み、リリースは未承認・未検証

本番DB、メール送信、環境変数、デプロイ、pushは変更していません。先行文書の「専用JWTを発行」という記述は、そのプロジェクトで発行可能と確認した手順ではありません。下記の資格情報の問題を解決するまで通知機能を公開しないでください。

## 利用者マスタ保存の修正

- 新規/編集の判定を入力Auth UIDから、開いた編集対象のIDへ変更。新規利用者のUIDをINSERTに含めます。
- 重複していたhidden idを削除。編集時はUIDをreadOnlyにし、変更されたUIDも保存前に拒否します。
- INSERT/UPDATEともSELECT idで返却件数1を確認。0件を成功扱いせずモーダルを維持し、権限不足/対象消失、重複、参照先なしを表示します。エラーは背景の一覧だけでなく、開いている編集モーダル内のalertにも表示します。
- 未設定の所属は空文字でなくNULL。UUID型・text型のどちらにも対応。登録済みの渡邊さんをこの修正のために再登録する必要はありません。

## スキーマ型の監査

今回の適用候補は schedule-visibility.sql、schedule-notification-logging.sql、visibility-memberships-approved.sql の3本のみです。legacy schema/repair/fix/add系は本番で再実行しません。

|対象|前提・確認事項|
|---|---|
|departments.id / user_profiles.department_id|実環境はuuid / text。3本の候補SQLはこの列をJOIN・代入・型変換しないため、所属権限には影響しません。アプリはUUID文字列で比較・保存します。text側に部署名等の既存値がある場合の整合性修復は別承認。所属カテゴリは独立テーブルです。|
|auth.users.id、user_profiles.id、schedules.id/created_by|uuid必須。visibility_access、各RPC、snapshotからのcast、membership FKが依存。|
|email_recipients.id、email_groups.id、email_group_members.group_id/recipient_id、schedules.email_recipient_id/email_group_id|uuid必須。既存列が違う場合ADD IF NOT EXISTSでは直らないため適用中止。|
|schedule_email_logs.id/schedule_id/requested_by|uuid想定。idのdefault、本文/件名/recipient_emailの必須制約、statusのCHECKがpending/sent/error/unknown/cancelledを許容するか確認。|
|visibility_memberships.user_id/category|uuid/text、複合一意/主キー必須。既存テーブルのCREATE IF NOT EXISTSは形を検証しません。|
|visibility、role、email、name、notification_changed|text / text[]想定。RPC RETURNS TABLEのname/emailがvarchar等なら明示castが必要な可能性があり、型出力を見てから修正。|
|active|boolean必須。NULLは権限チェックを通過しません。|
|auth.users.deleted_at/banned_until|所属SQLのアカウント検証が参照。列存在・timestamp型を確認。|

旧 schema.sql は department_id uuid の定義ですが、CREATE TABLE IF NOT EXISTS は既存textを変更しません。これを実環境の証明として扱わないこと。今回、text→uuidの一括変換や既存値の推測修正はしていません。

### まず必要な読み取り専用の確認

`supabase/visibility-preflight-readonly.sql` **だけ**をSQL Editorで実行し、全結果セットを確認してください。READ ONLYトランザクション内のメタデータSELECTのみで、個人の行・メール・キー・関数本文は取得しません。列型/default/nullability、制約、RLS/ポリシー、関数署名と実行権、トリガー、テーブル権限、writerロールを返します。

これは型・権限レビューを始める最小の一括調査です。未知のビュー/RPC/トリガーが見つかった場合は別途対象を限定して定義の確認が必要です。Data API公開schemaや署名方式はこのSQLで証明できません。キー値ではなく設定の種類だけを管理者に確認します。

渡邊さんはユーザー報告で登録完了（一般・active・役員）。承認済み5名の所属SQLは部署IDに依存せず、5名全員のauth/profile一致を再検証し、1名でも不整合なら全rollbackします。既存role・部署・activeを変更しません。スキーマ確認とvisibility移行を先に行う必要があります。

## 通知ログの資格情報：現在の実装は導入ブロッカー

NOLOGINロールはDBログインを発行せず、SQLを実行してもJWTは生成されません。Supabaseの通常のpublishable/anonキー、secret/service_roleキーは任意のcustom DB role用キーにはなりません。現実装はanon apikeyと別のBearer JWTを送るため、API gateway/PostgREST両方が受理する署名・claims・ロール切替が必要です。

Supabase管理の非対称署名鍵の秘密鍵を取得して任意JWTを発行できるとは仮定できません。legacy共有JWT secretによる独自署名が可能な構成でも、署名権限は他ロールの偽装まで可能な大きな権限です。このため署名秘密の提供・チャット貼付・アプリ配置は求めません。現在、発行者・有効期限更新・失効・gateway互換性は未確認です。既存ドキュメントのJWT手順は**条件付き設計案**であり、実行可能なプロビジョニング手順ではありません。

### 代替案（未実装・選択承認が必要）

1. **推奨候補：専用LOGIN DBロール + TLS直接接続/対応pooler。** サーバーだけに専用のDB接続資格情報を持たせ、2つのログ関数EXECUTEとschema USAGEだけを付与。現在のSECURITY DEFINERのactor/snapshot/宛先検証を維持し、通常予定の読み取りは利用者JWTのまま。custom JWT発行は不要。追加DBドライバ、ホスティングからの接続可否、poolerのcustom user対応、接続数制御と秘密情報の安全な設定が必要。NOLOGINの既存SQLをそのまま使えるわけではありません。PUBLIC由来の関数EXECUTE等も別途監査します。
2. **DB outbox + 専用ワーカー。** 利用者は認証・RLS付き関数で通知意図のみ作成、本文/宛先はDBから生成。結果確定は専用ワーカーのみ。再試行/冪等性を組み込めますが、現スコープより大きく、ワーカーの資格情報と運用が必要です。
3. **サーバーservice-role。** Supabaseが標準提供する資格情報で運用は簡単ですが、広いDB/RLS迂回権限を持ち最小権限ではありません。今のSQLはservice_roleからのRPC実行も剥奪しており、環境変数の置換だけでは動きません。安易なfallbackは実装せず、採用するなら脅威モデルと明示承認が必要です。
4. 既存の承認済み外部JWT発行基盤があり、Supabaseの設定がそのissuer/roleを受理することをステージングで証明できる場合のみ現方式を検討。新規の署名基盤をこの機能だけのために即席で作らないこと。

現コードはwriter未設定/拒否なら送信前に503で停止します。通知を有効化する前に上記の方式を選び、対応コード・移行を更新して検証してください。一般ユーザーからログ本文やsent結果を書けるRPCを公開する「簡略化」は不可です。

## RLS・回帰確認

追跡SQLではactiveプロフィールが予定アクセスの必須条件、管理者判定にもactiveが必要。所属は管理者のみ変更、一般の自己昇格は禁止。本人の無効プロフィール自体はSELECT可能ですが予定/マスタ/通知には到達できません。過去メール本文ログはactive管理者のみSELECT、クライアント書込不可。privateの作成者以外は管理者のみ、担当者での権限付与なし。予定が見える人は編集・削除・所属範囲内で公開化も可能という仕様は維持しています。

実環境の追加ビュー、RPC、PUBLIC経由の権限、ロール継承による迂回は未証明。特にwriterのテーブル権限チェックだけでは全schemaのPUBLIC関数実行権を網羅できません。プリフライトと実DB負の試験が必要です。ログとメール送信の原子性、送信直前の権限変更競合、pending/unknownの手動照合、レート制限未実装は残ります。

## 今回の試験

- ローカル35テスト成功（既存29 + 新規保存関連6）。純粋関数・APIモック・SQL/UI静的検査であり、実DB証明ではありません。
- TypeScript noEmit成功。
- Next.js 16.3.3 production build（webpack）成功。秘密envをコピーしない独立ディレクトリで実施。複数lockfileによるworkspace root推定警告あり（ビルド失敗なし）。
- 実UIでの新規/編集、重複UID、RLSでUPDATE 0行、実DB移行・再実行・RPC、実メールは未実施。ローカルモック成功をステージング/本番成功と扱わないこと。
