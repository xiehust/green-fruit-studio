import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button.tsx';

interface Editor {
  changed: boolean;
  saving: boolean;
  save: () => Promise<void>;
}

/**
 * 画面和台词写到一半去看别的标签：先存上，还是先不存。先不存也不会丢，回来还在；
 * 没有存上时留在原处，那里写着原因。
 */
export function UnsavedTab({
  open,
  editors,
  movesFocus,
  onSettled,
}: {
  open: boolean;
  editors: readonly Editor[];
  /** 换过去之后焦点由那边接手，不放回原来的按钮。 */
  movesFocus: boolean;
  /** 去看别的标签，还是留在这里。 */
  onSettled: (leave: boolean) => void;
}) {
  const [saving, setSaving] = useState(false);
  /** 保存有了结果。成不成功要等表单更新之后才知道。 */
  const [saved, setSaved] = useState(false);
  const unsaved = editors.some(({ changed }) => changed);
  const keepsFocus = useRef(true);
  const settle = useCallback(
    (leave: boolean) => {
      keepsFocus.current = !(leave && movesFocus);
      onSettled(leave);
    },
    [movesFocus, onSettled],
  );
  /** 点标签之前就点过保存，还没有结果。等它做完，存上了就不用问。 */
  const busyElsewhere = !saving && editors.some((editor) => editor.saving);
  useEffect(() => {
    if (open && !unsaved && !saving) settle(true);
  }, [open, unsaved, saving, settle]);
  useEffect(() => {
    if (!saved) return;
    setSaved(false);
    if (unsaved) settle(false);
  }, [saved, unsaved, settle]);

  async function save() {
    setSaving(true);
    for (const editor of editors) if (editor.changed) await editor.save();
    setSaving(false);
    setSaved(true);
  }
  return (
    <AlertDialog.Root
      open={open && !busyElsewhere}
      onOpenChange={(next) => {
        if (!next && !saving) settle(false);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="backdrop" />
        <AlertDialog.Popup className="popup dialog" finalFocus={() => keepsFocus.current}>
          <AlertDialog.Title className="dialog-title">画面和台词还没有保存</AlertDialog.Title>
          <AlertDialog.Description className="dialog-body">
            检查、报价和生成用的都是上次保存的内容。先不保存的话，写的内容会留着，回来可以接着改。
          </AlertDialog.Description>
          <div className="dialog-actions">
            <Button unlocked disabled={saving} onClick={() => settle(false)}>
              留在这里
            </Button>
            <Button unlocked disabled={saving} onClick={() => settle(true)}>
              先不保存
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => void save()}>
              {saving ? '正在保存…' : '保存并继续'}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
