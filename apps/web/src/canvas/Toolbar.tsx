import { useReactFlow, useViewport } from '@xyflow/react';
import { Keyboard, LocateFixed, Maximize, Minus, Plus } from 'lucide-react';
import { Button, IconButton } from '../ui/Button.tsx';
import { Popover } from '../ui/Popover.tsx';

const KEYS: readonly [string, string][] = [
  ['拖动、滚轮', '移动画布'],
  ['Ctrl 加滚轮，或 + 和 -', '放大、缩小'],
  ['0', '看全部'],
  ['方向键', '走到旁边的镜头'],
  ['回车', '展开制作过程，再按一次去分镜页'],
  ['双击', '去分镜页'],
  ['Alt 加左右方向键，或拖动镜头', '改这一场里的先后'],
  ['Esc', '收起制作过程，再按一次就不选'],
];

/** 画布下面那一条的右边：缩放、看全部、回到选中的镜头，以及操作方法。 */
export function Toolbar({
  onFit,
  onLocate,
}: {
  onFit: () => void;
  /** 没有选中镜头时没有。 */
  onLocate: (() => void) | undefined;
}) {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return (
    <div className="canvas-toolbar">
      <IconButton
        unlocked
        icon={LocateFixed}
        size="small"
        label="回到选中的镜头"
        disabled={!onLocate}
        onClick={onLocate}
      />
      <span className="canvas-toolbar-line" />
      <IconButton
        unlocked
        icon={Minus}
        size="small"
        label="缩小"
        onClick={() => void flow.zoomOut()}
      />
      <Button
        unlocked
        variant="quiet"
        size="small"
        aria-label={`现在是 ${Math.round(zoom * 100)}%，恢复到 100%`}
        onClick={() => void flow.zoomTo(1)}
      >
        {Math.round(zoom * 100)}%
      </Button>
      <IconButton
        unlocked
        icon={Plus}
        size="small"
        label="放大"
        onClick={() => void flow.zoomIn()}
      />
      <IconButton unlocked icon={Maximize} size="small" label="看全部" onClick={onFit} />
      <span className="canvas-toolbar-line" />
      <Popover
        title="操作方法"
        trigger={
          <button type="button" className="button quiet small icon-only" aria-label="操作方法">
            <Keyboard size={14} aria-hidden />
          </button>
        }
      >
        <dl className="canvas-keys">
          {KEYS.map(([key, what]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      </Popover>
    </div>
  );
}
