import { createContext, useContext, useEffect, useId } from 'react';
import { useBlocker } from 'react-router';
import { ConfirmDialog, type Question, useCancelConfirm, useConfirm } from './ui/Dialog.tsx';

/** 正在显示的、有未保存内容的表单。 */
const unsavedForms = new Set<string>();

/** 只看某一处里面的表单，例如一个对话框，关掉之前要先问。里面的表单会自己登记。 */
export const UnsavedScope = createContext<Set<string> | null>(null);

/**
 * 登记一个表单有没有未保存的内容。有的话，离开页面前会先确认。
 * useVersionedForm 和 useCreate 已经调用，用它们的页面不用再接。
 */
export function useUnsaved(unsaved: boolean) {
  const id = useId();
  const scope = useContext(UnsavedScope);
  useEffect(() => {
    if (!unsaved) return;
    unsavedForms.add(id);
    scope?.add(id);
    // 关闭、刷新或跳到别的网站时，由浏览器询问，文字由浏览器决定。
    const askBrowser = (event: BeforeUnloadEvent) => {
      if (unsavedForms.has(id)) event.preventDefault();
    };
    window.addEventListener('beforeunload', askBrowser);
    return () => {
      unsavedForms.delete(id);
      scope?.delete(id);
      window.removeEventListener('beforeunload', askBrowser);
    };
  }, [id, unsaved, scope]);
}

const LEAVE_QUESTION: Question = {
  title: '有未保存的修改',
  body: '离开后会丢失。确定要离开吗？',
  confirm: '离开，不保存',
  cancel: '留在这里',
  danger: true,
};

/** 返回一个函数：没有未保存的内容，或者用户同意放弃时，得到 true。 */
export function useConfirmLeave() {
  const confirm = useConfirm();
  return async () => unsavedForms.size === 0 || confirm(LEAVE_QUESTION);
}

/** 现在有没有没保存的内容。不是人点的换页，例如跟着预演走，有的话就不要换。 */
export const hasUnsaved = () => unsavedForms.size > 0;

/** 用户已经在别处确认过，例如删除正在编辑的内容，离开时不再询问。 */
export function discardUnsaved() {
  unsavedForms.clear();
}

/** 剧本页换一集、换一份拆分稿时只变问号后面的部分，写的内容一样会没有。 */
const pageOf = ({ pathname, search }: { pathname: string; search: string }) => pathname + search;

/** 点链接、前进和后退时先确认。整个界面只放一个，因为 React Router 只支持一个拦截。 */
export function LeaveGuard() {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      unsavedForms.size > 0 && pageOf(currentLocation) !== pageOf(nextLocation),
  );
  const cancelConfirm = useCancelConfirm();
  const isBlocked = blocker.state === 'blocked';
  // 正在问别的事时按了后退，先收起那一个，只问要不要离开。
  useEffect(() => {
    if (isBlocked) cancelConfirm();
  }, [isBlocked, cancelConfirm]);
  return (
    <ConfirmDialog
      open={isBlocked}
      question={LEAVE_QUESTION}
      onAnswer={(leave) => (leave ? blocker.proceed?.() : blocker.reset?.())}
    />
  );
}
