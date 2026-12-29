import { Dialog as Base } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { classes } from './classes.ts';

/**
 * 盖在页面上的对话框，里面可以填写内容。只是问一句时用 useConfirm。
 * 焦点不会跑到后面，按 Esc、点外面或右上角都会调用 onClose。
 */
export function Modal({
  open,
  onClose,
  title,
  wide = false,
  full = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  wide?: boolean;
  /** 占满整个窗口，用来看画面。 */
  full?: boolean;
  children: ReactNode;
}) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Base.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Base.Portal>
        <Base.Backdrop className="backdrop" />
        <Base.Popup
          ref={popup}
          className={classes('popup', 'dialog', 'modal', wide && 'wide', full && 'full')}
          // 不写时焦点会放在“关闭”上。
          initialFocus={() =>
            popup.current?.querySelector<HTMLElement>('[data-first-focus]') ?? true
          }
        >
          <header className="modal-header">
            <Base.Title className="dialog-title">{title}</Base.Title>
            <Base.Close className="button quiet small icon-only" aria-label="关闭">
              <X size={15} aria-hidden />
            </Base.Close>
          </header>
          {children}
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}
