import 'server-only';
import { createClient } from '@supabase/supabase-js';

// Code-level capability restriction only: this credential itself has broad RLS bypass.
// Provision only after explicit operator consent. Never expose the client or key.
export function createScheduleLogger(url: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return null;
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return {
    begin: (args: { actor: string; schedule_snapshot: object; recipient_uuid: string; recipient_address: string; mail_subject: string; mail_body: string }) =>
      client.rpc('begin_schedule_email_log', args),
    finish: (id: string, outcome: string) => client.rpc('finish_schedule_email_log', { log_uuid: id, outcome }),
  };
}
