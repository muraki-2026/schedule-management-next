# 実スキーマ照合・リリース条件（2026-12-17）

## 結論：ローカル実装のみ。本番適用は保留

提供された `section,details.txt` 全件を照合しました。本番DB・メール・環境変数・デプロイ・push は変更していません。

- `user_profiles.department_id` は text、`departments.id` は uuid。候補3本のSQLはこの列を結合・型変換しないため対応可能。古い schema/repair SQL は再実行しません。
- `user_profiles` に updated_at と auth.users FK がない構成も維持します。`schedules.created_by` は uuid、user_profiles FK があり対応しています。
- schedules の全許可RLS、ログの全員閲覧/INSERT、anon/authenticated の TRUNCATE/TRIGGER 等は visibility 移行対象表で置換・剥奪します。
- 別表 `profiles` は権限一覧に存在しますが構造が未提供です。無関係な表の変更はしません。
- `handle_new_user()` は未知の SECURITY DEFINER。リポジトリに実体定義はなく、移行の安全ゲートで **全体がロールバック** されます。名前だけを許可リストに加えたり、未知の関数を削除・権限剥奪して回避しません。

## 本番前に必要な2点

1. **追加のサーバー資格情報の利用に明示同意**。`SUPABASE_SERVICE_ROLE_KEY` に Supabase のサーバー secret/service-role credential を安全なホスティング設定で配置する方式を提案します。今回取得・参照・設定していません。チャットへの貼付は不要です。この資格情報自体には広範な RLS バイパス権限があり、最小権限の資格情報ではありません。専用サーバーモジュールが公開する能力を2つのログRPCに限定しても、漏洩・サーバー侵害時のリスクは残ります。`NEXT_PUBLIC` やブラウザへ絶対に置きません。同意されない場合はリリースを保留し、独立した信頼済みログ記録方式を別途設計します。ブラウザからログ本文/結果を書けるようにはしません。
2. **限定した関数・トリガー定義の確認**。`supabase/visibility-function-review-readonly.sql` は handle_new_user / is_admin_user と auth.users の関連トリガー、profiles の構造・ポリシーのみを返す読み取り専用SQLです。個人の行や鍵は取得しません。サインアップ経由の権限昇格や profiles 依存を確認してから、対象を限定した追加対応を決めます。現在のSQLをそのまま本番で実行しないでください。

## ログ・通知方式

独自JWT発行、専用NOLOGIN writer role、署名秘密の取得は廃止しました。呼び出し元は独立したユーザーJWTクライアントで getUser、active、schema version、RLS予定取得、保存済み宛先を検証します。特権クライアントは読み取りに使いません。送信前後の再確認、pending の先行保存、sent/error/unknown/cancelled の確定、保存失敗時の停止は維持します。

ログRPCは PUBLIC/anon/authenticated に公開せず service_role のみ EXECUTE を付与します（DB所有者・superuserの管理権限は別）。begin RPCもactorのアクセス、予定snapshot、宛先を再検証します。メール送信とDB更新は単一トランザクションではないため、pending/unknown の手動照合、レート制限・二重送信対策は引き続き運用上の課題です。

## 検証範囲

`tests/db` は別依存の PGlite（PostgreSQL WASM）です。提供メタデータの列・制約・RLS・grantを再構築し、個人データなしの合成ユーザーで移行と権限を実行検証します。auth関数/未知のsignup関数は明示したダミーであり、profiles は構造不明のスタブです。まず未知関数ゲートのロールバックを検証し、その **テスト用ダミーのみ** を除いて残りを検証します。本番の関数削除手順ではありません。Hosted Supabase の Auth/gateway/PostgREST と同一環境だとは主張しません。

実行: `npm ci --include=dev --prefix tests/db` → `node tests/db/integration.mjs`。通常の `npm test` はAPIモック/ロジックテストです。ローカルビルド成功だけで本番安全性・実メール配送を証明できません。

5名の承認済み所属SQLは追加のみ、既存管理者を維持します。渡邉さんの再登録は不要です。適用候補順序は visibility → logging → approved memberships。ただし上記ブロッカー解消・ステージング検証・承認後に限ります。

実行結果: Nodeテスト37件成功、分離PostgreSQL29項目成功、TypeScript noEmit成功、Next.js 16.3.3 webpack production build成功。ビルドは既存envをフレームワーク内部で読み込みますが、値の表示・取得・変更や実メール送信はしていません。workspace上位lockfile警告あり。
