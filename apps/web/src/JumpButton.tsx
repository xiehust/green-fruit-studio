import type { ReactNode } from 'react';

/** 移到这一页的另一处，并把焦点放过去。不改地址，所以有没保存的内容时也不会被拦住。 */
export function JumpButton({ to, children }: { to: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={() => {
        const target = document.getElementById(to);
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        target?.focus({ preventScroll: true });
      }}
    >
      {children}
    </button>
  );
}
