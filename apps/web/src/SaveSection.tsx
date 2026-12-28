import type { useVersionedForm, Versioned } from './useVersionedForm.ts';

/** 编辑页底部的冲突提示、保存结果和保存按钮，和 useVersionedForm 配合使用。 */
export function SaveSection<T extends Versioned, F extends object>({
  editor,
  describe,
}: {
  editor: ReturnType<typeof useVersionedForm<T, F>>;
  /** 按显示的样子列出每个字段，用来说明别人改了什么。 */
  describe: (data: T) => { label: string; value: string }[];
}) {
  const { saved, conflict, resolveConflict, message, saving, changed, uncertain } = editor;
  const before = describe(saved);
  return (
    <>
      {conflict && (
        <div className="notice warning" role="alert">
          <p>
            <strong>别人刚改过，你的修改还没有保存。</strong>你的输入还在上面的表单里。
          </p>
          <p>最新内容里与你看到的不同的地方：</p>
          <ul>
            {describe(conflict)
              .filter(({ value }, index) => value !== before[index]?.value)
              .map(({ label, value }) => (
                <li key={label}>
                  {label}：{value || '（空）'}
                </li>
              ))}
          </ul>
          <div className="actions">
            <button type="button" onClick={() => resolveConflict(true)}>
              保留我的修改，继续编辑
            </button>
            <button type="button" onClick={() => resolveConflict(false)}>
              放弃我的修改，使用最新内容
            </button>
          </div>
        </div>
      )}
      {message && (
        <p
          className={`notice ${message.kind}`}
          role={message.kind === 'error' ? 'alert' : 'status'}
        >
          {message.text}
        </p>
      )}
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={saving || !changed || conflict !== null}
        >
          保存
        </button>
        {saving ? (
          <span className="muted">正在保存…</span>
        ) : (
          changed &&
          !conflict && (
            <span className="muted">{uncertain ? '还不确定上次有没有保存' : '有未保存的修改'}</span>
          )
        )}
      </div>
    </>
  );
}
