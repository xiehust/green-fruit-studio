import { CSPProvider } from '@base-ui/react/csp-provider';
import { Tooltip } from '@base-ui/react/tooltip';
import type { ReactNode } from 'react';
import { ConfirmProvider } from './Dialog.tsx';
import { ToastProvider } from './Toast.tsx';
import './ui.css';

/** 组件共用的设置，包在整个界面外面。 */
export function UiProvider({ children }: { children: ReactNode }) {
  return (
    // 我们的内容安全策略不允许写在网页里的样式，所以让组件库不要插入。
    <CSPProvider disableStyleElements>
      <Tooltip.Provider delay={350}>
        <ToastProvider>
          <ConfirmProvider>{children}</ConfirmProvider>
        </ToastProvider>
      </Tooltip.Provider>
    </CSPProvider>
  );
}
