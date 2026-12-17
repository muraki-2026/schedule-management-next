# 公開範囲の導入計画（未適用）

現状は **リリース保留**。[実スキーマ照合・条件](visibility-final-review-ja.md) の2条件（サーバー資格情報の明示同意、未知のsignup関数定義審査）を先に解消してください。古い独自JWT発行手順は撤回済みです。

1. 限定読み取りSQL `visibility-function-review-readonly.sql` の結果を審査。未知のSECURITY DEFINERを名前だけで許可しない。
2. 別環境でバックアップ/ロールバックを準備し、visibility → notification-logging → memberships-approved の順を検証。古いschema/repair/policy SQLは再実行しない。
3. 同意後のみサーバーホスティングの秘密設定に `SUPABASE_SERVICE_ROLE_KEY` を設定。資格情報はチャット・ブラウザ・NEXT_PUBLICに置かない。独立ユーザー認証を特権クライアントへ置き換えない。
4. public/総務/役員/private、管理者/無効ユーザー、昇格拒否、ログ閲覧/直接書込拒否、通知の宛先再検証をステージングで確認。
5. メール配送成功/拒否/応答不明と履歴保存失敗を確認。unknown/pendingは手動照合し自動再送しない。監視とレート制限を準備。
6. 本番適用とデプロイは別途承認後。今回それらは実行していません。

既存全予定は初期publicです。所属は部署文字列とは別の承認済みmembershipで判定します。privateは作成者とactive管理者のみ。閲覧可能な予定の編集/削除を許す現仕様は維持します。過去メール本文ログはactive管理者だけが閲覧できます。
