import { AlertDialog } from '@base-ui/react/alert-dialog';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation } from 'react-router';
import { Button } from './Button.tsx';
import { FIXED_PRICE, PaidPriceContext } from './paid.ts';

export interface Question {
  title: string;
  /** 会有什么后果。 */
  body?: string;
  confirm: string;
  cancel?: string;
  /** 不能恢复，或者会丢东西。 */
  danger?: boolean;
  /** 会真的花钱。 */
  paid?: boolean;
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
  const { title, body, confirm, cancel = '取消', danger = false, paid = false } = question;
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
            {/* 问的话写定了，不会自己变。 */}
            <PaidPriceContext value={FIXED_PRICE}>
              <Button
                variant={paid ? 'paid' : danger ? 'danger' : 'primary'}
                onClick={() => onAnswer(true)}
              >
                {confirm}
              </Button>
            </PaidPriceContext>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

type Ask = (question: Question) => Promise<boolean>;
const ConfirmContext = createContext<{ ask: Ask; cancel: () => void } | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [question, setQuestion] = useState<Question>({ title: '', confirm: '' });
  const [open, setOpen] = useState(false);
  const waiting = useRef<(confirmed: boolean) => void>(undefined);

  const answer = useCallback((confirmed: boolean) => {
    setOpen(false);
    waiting.current?.(confirmed);
    waiting.current = undefined;
  }, []);
  const cancel = useCallback(() => answer(false), [answer]);
  // 换了地址，问的就不再是眼前的内容，一律当作取消。不然后退之后点“删除”，删的是另一页的东西。
  const { key } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: key 变化表示换了地址
  useLayoutEffect(() => cancel, [cancel, key]);
  const ask = useCallback<Ask>((next) => {
    // 一次只问一件事。前一个还没回答就又问，前一个算取消。
    waiting.current?.(false);
    setQuestion(next);
    setOpen(true);
    return new Promise((resolve) => {
      waiting.current = resolve;
    });
  }, []);
  const value = useMemo(() => ({ ask, cancel }), [ask, cancel]);
  return (
    <ConfirmContext value={value}>
      {children}
      <ConfirmDialog open={open} question={question} onAnswer={answer} />
    </ConfirmContext>
  );
}

function useConfirmContext() {
  const value = useContext(ConfirmContext);
  if (!value) throw new Error('外面缺少 UiProvider');
  return value;
}

/** 返回一个函数：弹出对话框，等人回答。取消，或者回答之前换了地址，都是 false。 */
export const useConfirm = (): Ask => useConfirmContext().ask;

/** 返回一个函数：有问题还没回答时，当作取消。 */
export const useCancelConfirm = () => useConfirmContext().cancel;
