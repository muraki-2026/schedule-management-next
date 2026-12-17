# 通知履歴復元・所属設定のセキュリティレビュー

> **追記：資格情報方式は未成立です。** [最終差分レビュー](visibility-final-review-ja.md) が優先です。下記「安全な署名環境でJWTを発行」はプロジェクトで実現可能と確認した手順ではなく、通常のSupabase APIキーでは代用できません。署名秘密の提供は求めません。通知公開を止め、専用DB LOGIN等の代替方式を選定してから実装・検証します。渡邊さんはユーザー報告で登録済みですが、所属SQLはDB側で全5名を再検証します。

## 判定
**コードとローカルモック試験まで。現時点では本番公開不可。** 実DBの移行/RLS/REST/RPC試験、専用JWTの発行・ローテーション運用、実UIと承認済み宛先への通知試験がリリースゲートです。本作業ではDB接続、メール送信、環境設定変更、pushをしていません。

## 修正内容
- 回帰していた `schedule_email_logs` の永続化を復元。ブラウザーの任意本文INSERTや公開ログ書込RPCは復活させません。HTTP入力はscheduleIdのみ、本人はgetUserで検証、内容/宛先はDBから生成します。
- 専用NOLOGIN/NOINHERITロール `schedule_log_writer` は2つのSECURITY DEFINER RPCだけを実行。テーブル読み書き権限を与えず、public/anon/authenticated/service_roleから両RPCの実行権限を剥奪。固定search_pathと完全修飾名を使用。既存ロールが高権限・他ロール所属・公開テーブル/ビュー権限持ち、またはPUBLIC由来のschema CREATE権限があれば移行を中止して運用者レビューを要求します。
- begin RPCは検証済みactor、現在の保存済み予定スナップショット一致、所属、active宛先/グループ、制限予定の受信者権限を再検証します。送信前にpendingを保存できなければ送信しません。finish RPCはpendingだけを固定状態へ遷移し、任意エラー本文やプロバイダー秘密情報を保存しません。
- 送信直前にユーザー権限で再取得。成功/拒否を永続化し、ネットワーク例外はunknown（送信されていないと断言しない）。更新失敗時は後続送信を止め、APIは受付成功を隠さず `logSaved:false` を返しUIに履歴更新失敗を表示。途中中止も既処理分を返します。レスポンスに宛先、本文、DB内部エラーを返しません。
- 宛先メールの空白・複数アドレス・ヘッダー風文字列を除外。既存visibility列でもNOT NULL/default/CHECKを再適用し、不正値は修正せず移行全体を失敗させます。

## サーバー専用資格情報（未設定）
1. 承認を得たプロジェクト管理者がステージングでlogging SQLを実行。`authenticator`から専用ロールへの切替が利用できることを確認します。管理サービスでカスタムPostgRESTロール/JWTが利用できない場合は**導入を止めて設計を相談**し、service-roleへ安易に置き換えないでください。
2. 管理者の安全な署名環境で、プロジェクトが受理する署名方式による `role: schedule_log_writer`、適切なiat/expを持つ短寿命JWTを発行。通常のユーザーJWT/anonキーでは作成できません。署名鍵・管理者キーをアプリに配置しません。署名方式/issuer/audienceは実プロジェクト設定に合わせて検証が必要です。この文書には実キーも生成コマンドも含めません。
3. 発行された専用JWTのみをデプロイ先のサーバー秘密設定 `SCHEDULE_LOG_WRITER_JWT` に保存。NEXT_PUBLIC接頭辞、ブラウザー、ログ、リポジトリ、チャットへの貼付禁止。Supabaseへのapikeyは既存anonキー、Authorizationは専用JWTです。
4. 失効/更新・漏洩時ロール権限剥奪の手順を用意。期限切れ/未設定なら履歴準備が失敗しメール送信は停止します。ローカルでは何も発行/変更していません。

## 承認済み5名の所属SQL
`supabase/visibility-memberships-approved.sql` は独立した全体トランザクションです。auth.usersとuser_profilesのメールをlower/trimで比較し、それぞれ厳密に1件、同一UUID、プロフィールactive、authアカウント未削除/非banを要求。1件でも欠ければ全員分rollback。現行Supabase auth.usersのdeleted_at/banned_until列が前提で、非互換環境は事前に確認してください。

|メール|追加所属|
|---|---|
|saya-o@murakigumi.co.jp|soumu|
|kanako-a@murakigumi.co.jp|soumu|
|etsuko-a@murakigumi.co.jp|soumu|
|umeta-t@murakigumi.co.jp|soumu（既存「管理者」を検証・維持）|
|watanabe-t@murakigumi.co.jp|executives|

アカウント作成、role変更、active変更、他所属削除はありません。ON CONFLICT DO NOTHINGで再実行可能。渡邊高志さんが登録済みとは仮定しません。未登録/不一致ならエラーで止め、本人確認と別承認の通常アカウント登録/プロフィール整備を完了してからSQL全体を再実行。メール誤字の推測や自動代替はしません。既存の未追跡3名作成SQLは変更・コミットしません。

## ステージング必須検証（すべて未実施）
元の `visibility-rollout-ja.md` のA〜Fマトリクスに加え、以下を実ユーザーJWTのREST/RPCとSET LOCAL ROLEの両方で確認します。

1. 旧ポリシーが全て置換され、匿名/非active/所属外ユーザーは予定に到達不可。自己role/active/email/所属の昇格、created_by変更、作成者偽装、CSV大量書込、REST直叩きを試験。所属のない公開先へのUPDATEも拒否。同一所属者がpublicへ広げられるのは現仕様のため運用承認を取る。
2. 一般ユーザーはログSELECT/INSERT/UPDATE/DELETE不可。管理者はSELECTのみ。予定をprivate→publicへ変更しても過去ログは非管理者から見えない。両logging RPCはanon、通常ユーザー、管理者ユーザー、service_roleからも呼出不可。専用writerはschedules/user_profiles/logsへの直接REST操作不可、membership変更/プロフィール昇格不可。writerのJWTをブラウザー試験に持ち込まない。
3. writerでbeginを呼び、非active actor/権限のないactor/古いsnapshot/未承認宛先/無効グループ/受信権限のないメール/不正メールを拒否。正常pendingをfinishで一度だけ確定でき、任意statusや確定後上書きを拒否（false）することを確認。
4. APIのメールプロバイダーはまずステージング用モックに置換。成功、4xx拒否、ネットワーク例外、begin失敗、finish失敗、複数宛先の途中失敗、pending直後の所属解除/予定変更を試験。UIの受付件数と履歴状態を照合し、再送を自動実行しないことを確認。実送信は別途承認したテスト用宛先のみ。
5. 2つの移行SQLを再実行して既存予定/ログ/所属を保持することを確認。既存の不正visibility/未知のSECURITY DEFINER/想定外writer権限で移行が全rollbackすることを確認。所属SQLは欠落/重複/非active/メールとUUID不一致/管理者role不一致の各fixtureで全員分rollbackし、正常時は5件追加かつ既存所属とrole不変。auth.users/profileの同時変更もロック待ちになることを確認。
6. 実環境固有のビュー、PUBLIC/ロール継承権限、公開schema以外の公開RPC、独自トリガー、追加列の型/FK/制約、PostgREST公開schema設定を監査。tracked SQLだけでは網羅できません。旧APIと旧プレビューの停止も必須。

## 残る制約
- DBと外部メール送信は単一トランザクションになりません。最終権限確認直後の変更競合は残ります。途中プロセス停止でpendingが残り、送信済みか未送信か不明な場合があります。pending/unknownは管理者がプロバイダー側記録と照合し、機械的再送禁止。
- sentはプロバイダー受付であり配達保証ではありません。バウンスWebhook、outboxワーカー、冪等送信キー、レート制限は未実装です。
- 過去本文ログは管理者のみですが、保持期間/削除運用は別途決定が必要。専用JWTが漏れるとログへの偽造/妨害が可能なためサーバー秘密として扱います。ユーザー向け経路には公開しません。
- 既存eslint設定は循環JSONエラーで起動不能という従前の制限があり、本変更では設定変更していません。ローカル単体テストは実DBのRLS証明にはなりません。
