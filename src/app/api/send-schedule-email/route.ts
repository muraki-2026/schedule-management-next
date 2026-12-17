import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { validNotificationRequest } from '@/lib/visibility';

export async function POST(req: NextRequest) {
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
    const body: unknown = await req.json();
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
    const results = [];
    for (const recipient of recipients.data as { id: string; name: string; email: string }[]) {
      // Recheck immediately before each send: membership/visibility may have changed.
      const fresh = await db.rpc('schedule_notification_recipients', { schedule_uuid: body.scheduleId });
      const current = await db.from('schedules').select('*').eq('id', body.scheduleId).single();
      if (fresh.error || current.error || JSON.stringify(current.data) !== JSON.stringify(schedule) || !fresh.data?.some((r: { id: string; email: string }) => r.id === recipient.id && r.email === recipient.email)) return fail(409, '予定または権限が変更されました。再確認してください。');
      try {
        const response = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to: [recipient.email], subject, text }) });
        results.push({ recipient, ok: response.ok, error: response.ok ? null : 'メールサービスで送信に失敗しました。' });
      } catch { results.push({ recipient, ok: false, error: 'メールサービスに接続できません。' }); }
    }
    return NextResponse.json({ results });
  } catch { return fail(400, 'リクエストを処理できません。'); }
}
