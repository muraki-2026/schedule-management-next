export const visibilityLabels = { public: '全員公開', soumu: '総務', executives: '役員', private: '個人' } as const;
export type Visibility = keyof typeof visibilityLabels;
export type Membership = { user_id: string; category: 'soumu' | 'executives' };
type Principal = { id: string; active: boolean; role: string };
export function allowedCategories(user: Principal | undefined, memberships: Membership[]): Visibility[] {
  if (!user?.active) return [];
  return (Object.keys(visibilityLabels) as Visibility[]).filter(v => user.role === '管理者' || v === 'public' || v === 'private' || memberships.some(m => m.user_id === user.id && m.category === v));
}
export function canAccess(user: Principal | undefined, memberships: Membership[], schedule: { visibility: Visibility; created_by: string | null }): boolean {
  if (!user?.active || !Object.hasOwn(visibilityLabels, schedule.visibility)) return false;
  return user.role === '管理者' || (allowedCategories(user, memberships).includes(schedule.visibility) && (schedule.visibility !== 'private' || schedule.created_by === user.id));
}
export function validNotificationRequest(value: unknown): value is { scheduleId: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 1 && typeof record.scheduleId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(record.scheduleId);
}
