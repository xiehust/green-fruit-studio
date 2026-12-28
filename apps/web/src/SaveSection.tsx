import type { useVersionedForm, Versioned } from './useVersionedForm.ts';

/** 编辑页底部的冲突提示、保存结果和保存按钮，和 useVersionedForm 配合使用。 */
export function SaveSection<T extends Versioned, F extends object>({
  editor,
  describe,
}: {
  editor: ReturnType<typeof useVersionedForm<T, F>>;
  /** 按显示的样子列出每个字段，用来说明最新内容和表单有什么不同。 */
  describe: (data: T) => { label: string; value: string }[];
}) {
  const { conflict, conflictInput, resolveConflict, message, saving, changed, uncertain } = editor;
  // 和表单比较，不和上次读到的比较：别人可能正好把我已保存的修改改了回去。
  // 填写有误、没法比较时，列出最新内容的全部字段。
  const input = conflictInput && describe(conflictInput);
  const differences = conflict
    ? describe(conflict).filter(({ value }, index) => value !== input?.[index]?.value)
    : [];
  return (
    <>
      {conflict && (
        <div className="notice warning" role="alert">
          <p>
            <strong>别人刚改过，你的修改还没有保存。</strong>你的输入还在上面的表单里。
          </p>
          {differences.length === 0 ? (
            <p>最新内容和你现在填的一样。</p>
          ) : (
            <>
              <p>最新内容里和你现在填的不同的地方：</p>
              <ul>
                {differences.map(({ label, value }) => (
                  <li key={label}>
                    {label}：{value || '（空）'}
                  </li>
                ))}
              </ul>
            </>
          )}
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
