import { Dialog } from '@base-ui/react/dialog';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useLocation } from 'react-router';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { EpisodePreview } from './EpisodePreview.tsx';

interface FullRequest {
  episodeId: string;
  /** 从哪个镜头开始。 */
  shotId: string | null;
  /** 从整集里的哪个时间开始，比 shotId 优先。从窄条打开时接着原来的地方放。 */
  startMs?: number;
  /** 关掉时停在哪里。 */
  onClose?: (ms: number) => void;
}

const FullPreviewContext = createContext<((request: FullRequest) => void) | null>(null);

/** 返回一个函数：打开占满窗口的整集预演，马上开始放。 */
export function useFullPreview() {
  const open = useContext(FullPreviewContext);
  if (!open) throw new Error('外面缺少 FullPreviewProvider');
  return open;
}

/** 占满窗口的整集预演，哪一页都能打开。放在外壳外面，换页时才不会重建。 */
export function FullPreviewProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<FullRequest | null>(null);
  const position = useRef(0);
  const close = useCallback(() => {
    // 这里只读一次，不放进 setRequest 的函数里：那里面不能有别的动作。
    if (document.fullscreenElement) void document.exitFullscreen();
    setRequest(null);
  }, []);
  const finish = () => {
    request?.onClose?.(position.current);
    close();
  };
  // 去了别的页面就收起来，例如点了“打开这个镜头”，或者按了后退。
  const { key } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: key 变化表示换了地址
  useEffect(() => close, [close, key]);

  return (
    <FullPreviewContext value={setRequest}>
      {children}
      <Dialog.Root
        open={request !== null}
        onOpenChange={(open) => {
          if (!open) finish();
        }}
      >
        <Dialog.Portal>
          <Dialog.Popup className="preview-dialog">
            <Dialog.Title className="visually-hidden">整集预演</Dialog.Title>
            {request && (
              <PageBoundary resetKey={request.episodeId}>
                <EpisodePreview
                  episodeId={request.episodeId}
                  currentShotId={request.shotId}
                  startMs={request.startMs}
                  onShotChange={() => {}}
                  onPosition={(ms) => {
                    position.current = ms;
                  }}
                  onCollapse={finish}
                  variant="full"
                />
              </PageBoundary>
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </FullPreviewContext>
  );
}
