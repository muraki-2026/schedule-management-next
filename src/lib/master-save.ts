export type MasterValues = Record<string, string | boolean | number | null>;

// Edit identity is trusted component state, never the submitted Auth UID.
export function masterSavePlan(kind: string, values: MasterValues, editId?: string) {
  const data = { ...values };
  const submittedId = String(data.id || '').trim();
  delete data.id;
  if (kind === 'user') {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(submittedId)) {
      throw new Error('Auth User ID は有効なUUIDを入力してください。');
    }
    if (editId && submittedId !== editId) throw new Error('編集中のAuth User IDは変更できません。');
    if (!editId) data.id = submittedId;
    if (data.department_id === '') data.department_id = null;
  }
  return { data, editId, operation: editId ? 'update' : 'insert' } as const;
}

export function masterSaveError(result: { error: { message: string; code?: string } | null; data: unknown[] | null }) {
  if (result.error?.code === '23505') return 'このIDまたは値は既に登録されています。既存データを編集してください。';
  if (result.error?.code === '23503') return '参照先が存在しません。Authユーザーや所属の登録を確認してください。';
  if (result.error) return `保存できませんでした: ${result.error.message}`;
  if (result.data?.length !== 1) return '保存結果を確認できません（対象なし、または権限不足）。一覧を再読込して確認してください。';
  return null;
}
