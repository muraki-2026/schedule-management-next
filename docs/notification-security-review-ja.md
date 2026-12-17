# 通知セキュリティ方針

現行の方式・残るブロッカーは [最終レビュー](visibility-final-review-ja.md) を参照してください。過去の独自JWT/writerロール発行案は撤回しました。

- ユーザー認証・権限判定・予定/宛先取得はユーザーJWTの独立クライアント。
- サーバーのみの `createScheduleLogger` が service-role credential で begin/finish RPC だけを呼びます。特権クライアントそのものをexportしません。
- このコード上の制限は資格情報の権限縮小ではありません。漏洩時の広範なRLSバイパスリスクへの明示同意が必要です。
- beginは権限、保存済みsnapshot、宛先を検証。ログ本文/結果のブラウザ書き込みは禁止。閲覧はactive管理者のみ。
- 送信前にpending保存。失敗なら送らず停止。配送後の履歴更新失敗は配送済みの可能性を表示し、自動再送しません。
- APIモックと分離PostgreSQL検証は実運用のAuth/gateway/配送を証明しません。未知のsignup関数の審査、ステージング実機テスト、監視・レート制限・手動照合が必要です。
