import { RotateCw } from 'lucide-react';
import { Button } from './ui/Button.tsx';
import { Notice } from './ui/Notice.tsx';

/** 操作后没有读到最新内容时的提示，和 useLatest 配合使用。 */
export function RefreshProblem({
  problem,
  refresh,
}: {
  problem: string;
  refresh: () => Promise<void>;
}) {
  if (!problem) return null;
  return (
    <Notice tone="error">
      <p>没有读到最新内容，下面显示的可能不是最新的：{problem}</p>
      <div className="actions">
        <Button unlocked size="small" icon={RotateCw} onClick={() => void refresh()}>
          重新读取
        </Button>
      </div>
    </Notice>
  );
}
