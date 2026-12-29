import { Dialog } from '@base-ui/react/dialog';
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation } from 'react-router';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { EpisodePreview } from './EpisodePreview.tsx';
import type { PreviewPlayer } from './player.ts';

interface FullRequest {
  episodeId: string;
  /** 从哪个镜头开始。页面里已经有这一集的窄条或抽屉时不用它，接着那里的地方放。 */
  shotId: string | null;
}
/** 页面里的窄条或抽屉。 */
interface PagePreview {
  episodeId: string;
  player: PreviewPlayer;
}

interface FullPreviewValue {
  open: (request: FullRequest) => void;
  attach: (preview: PagePreview) => () => void;
}
const FullPreviewContext = createContext<FullPreviewValue | null>(null);

function useFullPreviewContext() {
  const value = useContext(FullPreviewContext);
  if (!value) throw new Error('外面缺少 FullPreviewProvider');
  return value;
}

/**
 * 返回一个函数：打开占满窗口的整集预演，马上开始放。从哪里打开做的事都一样：页面里有这一集的窄条或抽屉时，
 * 接着它的地方放，关掉后它停在看到的地方；没有时从 shotId 开始。
 */
export const useFullPreview = () => useFullPreviewContext().open;

/** 页面里的窄条或抽屉登记自己，全屏才接得上。player 为 null 时还没有内容，不登记。 */
export function useAttachedPreview(episodeId: string, player: PreviewPlayer | null) {
  const { attach } = useFullPreviewContext();
  useEffect(
    () => (player ? attach({ episodeId, player }) : undefined),
    [attach, episodeId, player],
  );
}

/** 占满窗口的整集预演，哪一页都能打开。放在外壳外面，换页时才不会重建。 */
export function FullPreviewProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<(FullRequest & { startMs: number | undefined }) | null>(
    null,
  );
  const attached = useRef(new Set<PagePreview>());
  /** 全屏里看到了哪里。还没读到内容时为 null，这时关掉不能动页面里的那个。 */
  const seen = useRef<number | null>(null);
  const onPageOf = useCallback(
    (episodeId: string) => [...attached.current].findLast((one) => one.episodeId === episodeId),
    [],
  );
  const value = useMemo<FullPreviewValue>(
    () => ({
      open: (wanted) => {
        const player = onPageOf(wanted.episodeId)?.player;
        player?.pause();
        seen.current = null;
        // 有了开始的时间就不再给镜头，否则读到之后又会移回那个镜头的开头。
        setRequest({
          episodeId: wanted.episodeId,
          shotId: player ? null : wanted.shotId,
          startMs: player?.position,
        });
      },
      attach: (preview) => {
        attached.current.add(preview);
        return () => void attached.current.delete(preview);
      },
    }),
    [onPageOf],
  );
  const close = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    setRequest(null);
  }, []);
  const finish = () => {
    // 停在看到的地方。页面选中的不变，要去那个镜头再点“去这个镜头”。
    if (request && seen.current !== null) onPageOf(request.episodeId)?.player.seek(seen.current);
    close();
  };
  /** 按钮的说明正显示着时，Esc 默认只收起说明，要再按一次。这里一次就关掉。 */
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    finish();
  };
  // 去了别的页面就收起来，例如点了“打开这个镜头”，或者按了后退。
  const { key } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: key 变化表示换了地址
  useEffect(() => close, [close, key]);

  return (
    <FullPreviewContext value={value}>
      {children}
      <Dialog.Root
        open={request !== null}
        onOpenChange={(open) => {
          if (!open) finish();
        }}
      >
        <Dialog.Portal>
          <Dialog.Popup className="preview-dialog" onKeyDownCapture={onKeyDown}>
            <Dialog.Title className="visually-hidden">整集预演</Dialog.Title>
            {request && (
              <PageBoundary resetKey={request.episodeId}>
                <EpisodePreview
                  episodeId={request.episodeId}
                  currentShotId={request.shotId}
                  startMs={request.startMs}
                  onShotChange={() => {}}
                  onPosition={(ms) => {
                    seen.current = ms;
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
