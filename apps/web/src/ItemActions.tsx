import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiFailure, api } from './api.ts';
import { discardUnsaved } from './unsaved.ts';

/** 角色、造型和地点的停用、恢复和删除，并说明规则。 */
export function ItemActions({
  label,
  name,
  url,
  disabled,
  hasApproved,
  parentPath,
  onChanged,
}: {
  label: string;
  name: string;
  url: string;
  disabled: boolean;
  /** 自己，或者角色的任何一个造型，有过定稿。 */
  hasApproved: boolean;
  /** 删除后回到哪里。 */
  parentPath: string;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(what: string, action: () => Promise<unknown>) {
    setBusy(true);
    setProblem('');
    try {
      await action();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(
        error.uncertain
          ? `不确定有没有${what}，请再试一次：${error.message}`
          : `没有${what}：${error.message}`,
      );
    } finally {
      setBusy(false);
    }
  }

  const setDisabled = (disable: boolean) =>
    run(disable ? '停用' : '恢复', async () => {
      await api('POST', `${url}/${disable ? 'disable' : 'restore'}`);
      onChanged();
    });

  function remove() {
    const extra = label === '角色' ? '它的造型和参考图也会一起删除，' : '它的参考图也会一起删除，';
    if (!window.confirm(`删除${label}“${name}”？${extra}不能恢复。`)) return;
    void run('删除', async () => {
      await api('DELETE', url).catch((error) => {
        // 上次其实已经删掉了，只是没收到回答。
        if (!(error instanceof ApiFailure && error.code === 'not_found')) throw error;
      });
      // 已经确认过删除，写到一半的内容也不要了。
      discardUnsaved();
      await navigate(parentPath, { replace: true });
    });
  }

  return (
    <section className="card">
      <h2>停用和删除</h2>
      <p className="muted">
        停用后不能定稿，也不能用于新的镜头；已有的定稿会保留，随时可以恢复。
        {hasApproved
          ? `这个${label}有过定稿，可能已被引用，所以不能删除，只能停用。`
          : `还没有定稿过的${label}可以删除；有过定稿就只能停用。`}
      </p>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => void setDisabled(!disabled)}>
          {disabled ? '恢复使用' : '停用'}
        </button>
        {!hasApproved && (
          <button type="button" disabled={busy} onClick={remove}>
            删除
          </button>
        )}
      </div>
    </section>
  );
}
