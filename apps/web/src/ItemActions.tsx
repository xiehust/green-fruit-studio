import { Ban, RotateCcw, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { api } from './api.ts';
import { Problem } from './Problems.tsx';
import { Button } from './ui/Button.tsx';
import { useConfirm } from './ui/Dialog.tsx';
import { notify } from './ui/Toast.tsx';
import { discardUnsaved } from './unsaved.tsx';
import { ignoreNotFound, useAction } from './useAction.ts';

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
  const confirm = useConfirm();
  const { run, busy, problem } = useAction();

  const setDisabled = (disable: boolean) =>
    run(disable ? '停用' : '恢复', async () => {
      await api('POST', `${url}/${disable ? 'disable' : 'restore'}`);
      onChanged();
    });

  async function remove() {
    const extra = label === '角色' ? '它的造型和参考图也会一起删除，' : '它的参考图也会一起删除，';
    const confirmed = await confirm({
      title: `删除${label}“${name}”？`,
      body: `${extra}不能恢复。`,
      confirm: `删除${label}`,
      danger: true,
    });
    if (!confirmed) return;
    await run('删除', async () => {
      await api('DELETE', url).catch(ignoreNotFound);
      // 已经确认过删除，写到一半的内容也不要了。
      discardUnsaved();
      await navigate(parentPath, { replace: true });
      notify(`已删除${label}“${name}”`);
    });
  }

  return (
    <section className="inspector-section">
      <h2>停用和删除</h2>
      <p className="muted">
        停用后不能定稿，也不能用于新的镜头；已有的定稿会保留，随时可以恢复。
        {hasApproved
          ? `这个${label}有过定稿，可能已被引用，所以不能删除，只能停用。`
          : `没有定稿过、也没有用在场和镜头里的${label}可以删除，其余只能停用。`}
      </p>
      <Problem text={problem} />
      <div className="actions">
        <Button
          size="small"
          icon={disabled ? RotateCcw : Ban}
          disabled={busy}
          onClick={() => void setDisabled(!disabled)}
        >
          {disabled ? '恢复使用' : '停用'}
        </Button>
        {!hasApproved && (
          <Button
            size="small"
            variant="danger"
            icon={Trash2}
            disabled={busy}
            onClick={() => void remove()}
          >
            删除
          </Button>
        )}
      </div>
    </section>
  );
}
