import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Button } from '../ui/Button.tsx';
import { scrollByPage } from '../ui/movement.ts';
import { Notice } from '../ui/Notice.tsx';
import { notify } from '../ui/Toast.tsx';

/**
 * 关掉导入的对话框之后，才知道没有导入成。这时可能已经去了别的页面，所以不放在某一页里：看过、或者
 * 重新导入之前一直留着，回到首页或剧本页就看得到。
 */
let problem = '';
let shown = 0;
const listeners = new Set<() => void>();

function update(next: string) {
  problem = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function reportLateImport(text: string) {
  update(text);
  // 现在的页面不显示它，先说一声，去哪里看。
  if (shown === 0) notify('刚才的剧本可能没有导入，回到首页看原因', 'bad');
}
/** 看过了，或者又开始导入。 */
export const clearLateImport = () => update('');

export function LateImportProblem() {
  const text = useSyncExternalStore(subscribe, () => problem);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    shown += 1;
    return () => {
      shown -= 1;
    };
  }, []);
  useEffect(() => {
    if (text) scrollByPage(box.current, { block: 'nearest' });
  }, [text]);
  if (!text) return null;
  return (
    <div ref={box} className="problem">
      <Notice tone="error">
        <p>{text}</p>
        <div className="actions">
          <Button unlocked size="small" variant="quiet" onClick={clearLateImport}>
            知道了
          </Button>
        </div>
      </Notice>
    </div>
  );
}
