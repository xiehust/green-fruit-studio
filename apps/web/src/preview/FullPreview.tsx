import { Dialog } from '@base-ui/react/dialog';
import type { FinalPlan } from '@green-fruit/shared';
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
import type { PreviewPlayer, ShotPlace } from './player.ts';

interface FullRequest {
  episodeId: string;
  /** 从整集里的哪个时间开始放。 */
  startMs: number;
  /** 从成片页打开的，照成片的计划放。 */
  plan?: FinalPlan | undefined;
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
 * 返回一个函数：打开占满窗口的整集预演，从 startMs 开始放。从哪里打开做的事都一样：页面里有这一集的窄条或
 * 抽屉时，它先停下，关掉全屏后停在看到的地方。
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
  const [request, setRequest] = useState<FullRequest | null>(null);
  const attached = useRef(new Set<PagePreview>());
  /** 全屏里看到了哪里。还没读到内容时为 null，这时关掉不能动页面里的那个。 */
  const seen = useRef<ShotPlace | null>(null);
  const onPageOf = useCallback(
    (episodeId: string) => [...attached.current].findLast((one) => one.episodeId === episodeId),
    [],
  );
  const value = useMemo<FullPreviewValue>(
    () => ({
      open: (wanted) => {
        onPageOf(wanted.episodeId)?.player.pause();
        seen.current = null;
        setRequest(wanted);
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
    if (request && seen.current) onPageOf(request.episodeId)?.player.seekTo(seen.current);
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
                  currentShotId={null}
                  startMs={request.startMs}
                  plan={request.plan}
                  onShotChange={() => {}}
                  onPosition={(place) => {
                    seen.current = place;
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
