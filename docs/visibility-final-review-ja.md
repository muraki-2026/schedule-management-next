# 実スキーマ照合・最終レビュー（2026-12-17）

## 状態

ローカル修正・検証完了。本番DB/環境変数/デプロイ/push/メール送信は未実施。サーバー専用service-roleの利用は承認済みですが、Vercel Productionの `SUPABASE_SERVICE_ROLE_KEY` 設定完了は未確認です。秘密値の参照・表示はしていません。追加メタデータ提出は現時点では不要です。実施順序は [導入手順](visibility-rollout-ja.md) に集約しました。

## 提供資料との照合

`section,details.txt` の列・制約・RLS・GRANTに加え、`section,details2.txt` の実関数全文、Authトリガー、profiles列・制約を確認しました。後者は `tests/db/function-export.json` に内容を保持しています（ユーザー行・秘密鍵なし）。

- `handle_new_user()` は引数なし、RETURNS trigger、plpgsql、SECURITY DEFINER。`public.profiles(id,email,is_admin)` にNEW.id/NEW.emailと特定メール一致時の真偽値を挿入し、NEWを返します。`on_auth_user_created` はauth.usersのAFTER INSERT・FOR EACH ROWで、この関数を実行します。
- 移行の事前ゲートは型・引数・言語・SECURITY DEFINER・関数設定と**本体全文**を照合します。CRLFと前後空白だけを正規化し、コメントやSQL内容は削りません。同名でも本体変更は拒否。トリガーは接続先・件数・イベント・有効状態・引数・WHEN条件を確認します。
- 合致時だけ `search_path=''` に固定し、PUBLIC/anon/authenticated の直接EXECUTEを剥奪。関数本体・所有者・既存Authトリガーは維持します。一般SECURITY DEFINER監査から名前を除外せず、別の未審査RPCは引き続き停止します。継承されたEXECUTEが残っても監査で停止します。
- `public.profiles` はuuid PK/FK(auth.users)、email text、is_admin boolean、RLS有効、提供範囲にpolicyなし。**この別テーブルや既存行は変更・削除しません。** 既存の特定メールis_admin処理も今回変更しません。公開範囲の管理者判定には別の `user_profiles.role/active` を使います。
- `is_admin_user(uid uuid)` の実定義もfixtureとして使用。移行後はactiveな「管理者」を判定し、空search_pathと修飾済みテーブル名で保護します。
- `user_profiles.department_id` はtext、departments.idはuuid。今回の3本はその型を変更しません。user_profilesにupdated_at/Auth FKがない構造も維持。既存の利用者マスタ新規保存修正はそのままです。

## 資格情報・ログ

実装はSupabaseの既存service-role資格情報をサーバー専用モジュールに閉じ込め、公開する機能をbegin/finishの2つのログRPCに限定しています。これは資格情報自体が最小権限という意味ではありません。漏洩時には広範囲のRLSバイパス権限があるため、ブラウザ・NEXT_PUBLIC・チャット・ログに置かないでください。

認証、active検査、schema version、予定・宛先の読み取りは独立したユーザーJWTクライアントです。ログRPCはPUBLIC/anon/authenticatedから実行不可で、service_roleのみ許可（DB所有者などの管理権限は別）。actor・snapshot・宛先をDBでも再確認します。送信前pending保存と送信後sent/error/unknown/cancelled確定、保存失敗時の停止を維持します。メール送信とDB更新は単一トランザクションではありません。unknown/pending照合・レート制限・重複送信対策は運用上の残課題です。

## 実際の検証と限界

- Nodeユニット/APIモックテスト: 37件成功（利用者マスタ新規/既存保存を含む）。
- PGliteの実PostgreSQL: 38項目成功。 実エクスポートの関数・Authトリガー・profilesを復元し、移行/ログ/再実行、RLS、権限、改変関数拒否、無効トリガー拒否、未知RPC拒否を検証。既存profiles行を保持し、直接EXECUTEのない非所有者Auth相当ロールからのINSERTでもsignup処理が動くことを確認。
- TypeScript `--noEmit`、Next.js 16.3.3 webpack production build成功。workspace側lockfile警告あり。ビルドはフレームワークが既存.env.localを通常ロードしますが、値の表示・取得・変更はしていません。

PGliteはHosted Supabaseそのものではありません。auth.uidはセッション設定のモック、auth.usersは提供列＋合成PK、Auth相当ロールは試験専用です。HostedのAuth登録、JWT/gateway/PostgREST、実際のロール継承、Data API露出、実メール送信、Vercel資格情報設定は未検証。承認済み5名membership SQLは静的検証のみで、実アカウントへの適用はまだです。

本番前に旧送信APIを保護する必要があります。新版を先に一般公開しない・旧APIを無防備に戻さない条件を含め、導入手順に従ってください。
