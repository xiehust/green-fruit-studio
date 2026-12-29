import { AlertDialog } from '@base-ui/react/alert-dialog';
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from 'react';
import { Button } from './Button.tsx';

export interface Question {
  title: string;
  /** 会有什么后果。 */
  body?: string;
  confirm: string;
  cancel?: string;
  /** 不能恢复，或者会丢东西。 */
  danger?: boolean;
}

/** 做之前先问清楚。按 Esc 就是取消；焦点先放在“取消”上，避免误按回车。 */
export function ConfirmDialog({
  open,
  question,
  onAnswer,
}: {
  open: boolean;
  question: Question;
  onAnswer: (confirmed: boolean) => void;
}) {
  const { title, body, confirm, cancel = '取消', danger = false } = question;
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onAnswer(false);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="backdrop" />
        <AlertDialog.Popup className="popup dialog">
          <AlertDialog.Title className="dialog-title">{title}</AlertDialog.Title>
          {body && (
            <AlertDialog.Description className="dialog-body">{body}</AlertDialog.Description>
          )}
          <div className="dialog-actions">
            <AlertDialog.Close render={<Button>{cancel}</Button>} />
            <Button variant={danger ? 'danger' : 'primary'} onClick={() => onAnswer(true)}>
              {confirm}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

type Ask = (question: Question) => Promise<boolean>;
const ConfirmContext = createContext<Ask | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [question, setQuestion] = useState<Question>({ title: '', confirm: '' });
  const [open, setOpen] = useState(false);
  const waiting = useRef<(confirmed: boolean) => void>(undefined);

  const answer = useCallback((confirmed: boolean) => {
    setOpen(false);
    waiting.current?.(confirmed);
    waiting.current = undefined;
  }, []);
  const ask = useCallback<Ask>((next) => {
    // 一次只问一件事。前一个还没回答就又问，前一个算取消。
    waiting.current?.(false);
    setQuestion(next);
    setOpen(true);
    return new Promise((resolve) => {
      waiting.current = resolve;
    });
  }, []);
  return (
    <ConfirmContext value={ask}>
      {children}
      <ConfirmDialog open={open} question={question} onAnswer={answer} />
    </ConfirmContext>
  );
}

/** 返回一个函数：弹出对话框，等人回答。取消时为 false。 */
export function useConfirm(): Ask {
  const ask = useContext(ConfirmContext);
  if (!ask) throw new Error('外面缺少 UiProvider');
  return ask;
}
