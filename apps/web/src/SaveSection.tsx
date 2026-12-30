import { CircleCheck } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button } from './ui/Button.tsx';
import { scrollByPage } from './ui/movement.ts';
import { Notice } from './ui/Notice.tsx';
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
  const bar = useRef<HTMLDivElement>(null);
  const failed = conflict !== null || message?.kind === 'error';
  // 右栏的保存栏固定在底部，提示就在里面；别处的可能在屏幕外，出现时滚过去。
  useEffect(() => {
    if (failed) scrollByPage(bar.current, { block: 'nearest' });
  }, [failed]);
  return (
    <div ref={bar} className="save-bar">
      {conflict && (
        <Notice tone="warning" role="alert">
          <p>
            <strong>别人刚改过，你的修改还没有保存。</strong>你的输入还在上面的表单里。
          </p>
          {differences.length === 0 ? (
            <p>最新内容和你现在填的一样。</p>
          ) : (
            <>
              <p>最新内容里和你现在填的不同的地方：</p>
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 内容多时要能用键盘滚动 */}
              <ul className="differences" tabIndex={0}>
                {differences.map(({ label, value }) => (
                  <li key={label}>
                    {label}：{value || '（空）'}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="actions">
            <Button unlocked size="small" onClick={() => resolveConflict(true)}>
              保留我的修改，继续编辑
            </Button>
            <Button unlocked size="small" onClick={() => resolveConflict(false)}>
              放弃我的修改，使用最新内容
            </Button>
          </div>
        </Notice>
      )}
      {message?.kind === 'error' && (
        <Notice tone="error">
          <p>{message.text}</p>
        </Notice>
      )}
      <div className="actions">
        <Button type="submit" variant="primary" disabled={saving || !changed || conflict !== null}>
          保存
        </Button>
        {message?.kind === 'success' && (
          <p className="saved" role="status">
            <CircleCheck size={15} aria-hidden />
            {message.text}
          </p>
        )}
        {saving && <span className="muted">正在保存…</span>}
        {conflict && <span className="unsaved">还没有保存，请先在上面选一种处理办法</span>}
        {!saving && !conflict && changed && (
          <span className="unsaved">{uncertain ? '还不确定上次有没有保存' : '有未保存的修改'}</span>
        )}
      </div>
    </div>
  );
}
