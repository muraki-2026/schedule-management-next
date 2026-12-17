import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { validNotificationRequest } from '@/lib/visibility';

export async function POST(req: NextRequest) {
  const results: { ok: boolean; delivery: string; logSaved: boolean }[] = [];
  const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
  try {
    const authorization = req.headers.get('authorization');
    if (!authorization?.match(/^Bearer \S+$/)) return fail(401, 'ログインが必要です。');
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) return fail(503, '設定がありません。');
    const db = createClient(url, key, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth, error: authError } = await db.auth.getUser(authorization.slice(7));
    if (authError || !auth.user) return fail(401, '認証できません。');
    let body: unknown;
    try { body = await req.json(); } catch { return fail(400, 'JSONが不正です。'); }
    if (!validNotificationRequest(body)) return fail(400, 'scheduleId のみ指定してください。');
    const version = await db.rpc('visibility_schema_version');
    if (version.error || version.data !== 1) return fail(503, '公開範囲の移行が必要です。');
    const profile = await db.from('user_profiles').select('active').eq('id', auth.user.id).single();
    if (profile.error || !profile.data?.active) return fail(403, '利用できません。');
    const { data: schedule, error } = await db.from('schedules').select('*').eq('id', body.scheduleId).single();
    if (error || !schedule) return fail(404, '予定を取得できません。');
    const recipients = await db.rpc('schedule_notification_recipients', { schedule_uuid: body.scheduleId });
    if (recipients.error) return fail(503, '宛先を確認できません。');
    if (!recipients.data?.length) return fail(400, '権限を満たす有効な送信先がありません。');
    const masters = await db.from('master_items').select('id,name');
    if (masters.error) return fail(503, 'マスタを取得できません。');
    const name = (id: string, fallback: string) => masters.data.find(m => m.id === id)?.name || fallback || '未設定';
    const changed: string[] = schedule.notification_changed || [];
    const line = (label: string, value: string, ...keys: string[]) => (keys.some(k => changed.includes(k)) ? '※' : '') + label + '：' + value;
    const subject = '【予定通知】' + schedule.title;
    const text = [ '保存済みの予定をお知らせします。※は直近の保存で変更された項目です。',
      line('件名', schedule.title, 'title'), line('日付', schedule.schedule_date, 'schedule_date'),
      line('時間', (schedule.start_time || '終日') + (schedule.end_time ? '〜' + schedule.end_time : ''), 'start_time','end_time'),
      line('担当者', name(schedule.assignee_id, schedule.assignee_text), 'assignee_id','assignee_text'),
      line('予定区分', name(schedule.schedule_type_id, schedule.schedule_type_text), 'schedule_type_id','schedule_type_text'),
      line('場所', name(schedule.place, schedule.place_text), 'place','place_text'), line('メモ', schedule.memo || '', 'memo') ].join('\n');
    const apiKey = process.env.RESEND_API_KEY, from = process.env.EMAIL_FROM;
    if (!apiKey || !from) return fail(503, 'メール設定がありません。');
    // A dedicated server-only JWT has EXECUTE on two logging RPCs, no table access.
    const writerToken = process.env.SCHEDULE_LOG_WRITER_JWT;
    if (!writerToken) return fail(503, "通知履歴のサーバー設定がありません。送信していません。");
    const logger = createClient(url, key, { global: { headers: { Authorization: 'Bearer ' + writerToken } }, auth: { persistSession: false, autoRefreshToken: false } });
    const stop = (status: number, error: string) => NextResponse.json({ error, results }, { status });
    const finish = async (id: string, outcome: string) => {
      try { const saved = await logger.rpc('finish_schedule_email_log', { log_uuid: id, outcome }); return !saved.error && saved.data === true; }
      catch { return false; }
    };
    for (const recipient of recipients.data as { id: string; name: string; email: string }[]) {
      // Recheck immediately before each send: membership/visibility may have changed.
      const fresh = await db.rpc('schedule_notification_recipients', { schedule_uuid: body.scheduleId });
      const current = await db.from('schedules').select('*').eq('id', body.scheduleId).single();
      if (fresh.error || current.error || JSON.stringify(current.data) !== JSON.stringify(schedule) || !fresh.data?.some((r: { id: string; email: string }) => r.id === recipient.id && r.email === recipient.email)) return stop(409, "予定または権限が変更されました。一部送信済みの場合があります。自動再送しないでください。");
      // Persist intent BEFORE the external side effect. No client-provided mail content is accepted.
      let logId: string;
      try {
        const prepared = await logger.rpc('begin_schedule_email_log', { actor: auth.user.id, schedule_snapshot: schedule, recipient_uuid: recipient.id, recipient_address: recipient.email, mail_subject: subject, mail_body: text });
        if (prepared.error || typeof prepared.data !== 'string') return stop(503, "通知履歴を保存できません。残りの宛先には送信していません。");
        logId = prepared.data;
      } catch { return stop(503, "通知履歴を保存できません。残りの宛先には送信していません。"); }
      // Recheck after logging too, before releasing any content to the mail provider.
      const latest = await db.rpc('schedule_notification_recipients', { schedule_uuid: body.scheduleId });
      const latestSchedule = await db.from('schedules').select('*').eq('id', body.scheduleId).single();
      if (latest.error || latestSchedule.error || JSON.stringify(latestSchedule.data) !== JSON.stringify(schedule) || !latest.data?.some((r: { id: string; email: string }) => r.id === recipient.id && r.email === recipient.email)) {
        const logSaved = await finish(logId, 'cancelled');
        results.push({ ok: false, delivery: 'cancelled', logSaved });
        return stop(409, "予定または権限が変更されたため中止しました。自動再送しないでください。");
      }
      let delivery: 'sent' | 'error' | 'unknown';
      try {
        const response = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to: [recipient.email], subject, text }) });
        delivery = response.ok ? 'sent' : 'error';
      } catch { delivery = 'unknown'; }
      const logSaved = await finish(logId, delivery);
      results.push({ ok: delivery === 'sent', delivery, logSaved });
      if (!logSaved) return stop(503, "送信処理後の履歴更新に失敗しました。再送せず管理者に確認してください。");
      if (delivery === 'unknown') return stop(502, "メールサービスの応答を確認できません。送信済みの可能性があるため再送せず管理者に確認してください。");
    }
    return NextResponse.json({ results });
  } catch { return NextResponse.json({ error: '処理結果を確認できません。自動再送せず管理者に確認してください。', results }, { status: 503 }); }
}
