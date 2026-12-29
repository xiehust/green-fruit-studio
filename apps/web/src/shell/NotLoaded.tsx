import { RotateCw, WifiOff } from 'lucide-react';
import { Button } from '../ui/Button.tsx';

/** 顶栏和侧栏没读到时的一句话。会自己再试，也可以马上点。 */
export function NotLoaded({ what, onRetry }: { what: string; onRetry: () => void }) {
  const text = `没读到${what}，会自动再试`;
  return (
    <div className="not-loaded">
      <WifiOff size={14} aria-hidden />
      <span className="cut" title={text}>
        {text}
      </span>
      <Button size="small" variant="quiet" icon={RotateCw} onClick={onRetry}>
        现在再试
      </Button>
    </div>
  );
}
