import { Toast as Base } from '@base-ui/react/toast';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import type { ReactNode } from 'react';

const manager = Base.createToastManager();

/**
 * 右下角冒出来、过几秒自己消失的通知。只用来说一声做好了，或者和现在看的内容无关的失败；
 * 要人处理的事、不确定的结果和冲突，写在页面里，不能放在这里。
 */
export function notify(text: string, tone: 'ok' | 'bad' = 'ok') {
  manager.add({ title: text, type: tone, priority: tone === 'bad' ? 'high' : 'low' });
}

export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <Base.Provider toastManager={manager}>
      {children}
      <Base.Portal>
        <Base.Viewport className="toasts" aria-label="通知">
          <Toasts />
        </Base.Viewport>
      </Base.Portal>
    </Base.Provider>
  );
}

function Toasts() {
  const { toasts } = Base.useToastManager();
  return toasts.map((toast) => (
    <Base.Root key={toast.id} toast={toast} className={`popup toast ${toast.type}`}>
      {toast.type === 'bad' ? (
        <CircleAlert size={16} aria-hidden />
      ) : (
        <CircleCheck size={16} aria-hidden />
      )}
      <Base.Title className="toast-text" render={<p />} />
      {/* 通知一条一条全部显示，不叠起来，所以这个按钮一直看得见，也要一直念得出来。 */}
      <Base.Close
        className="button quiet small icon-only"
        aria-label="关闭通知"
        aria-hidden={false}
      >
        <X size={14} aria-hidden />
      </Base.Close>
    </Base.Root>
  ));
}
