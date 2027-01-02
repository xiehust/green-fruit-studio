import {
  barAt,
  type CutShotInput,
  closest,
  cutProblem,
  DEFAULT_FRAME_RATE,
  draftStarts,
  type SongCut,
  type SongTiming,
  SPAN_MIN_MS,
  snapPointsOf,
  sungIn,
  type TimelineShot,
} from '@green-fruit/shared';
import {
  ArrowRight,
  CircleCheck,
  Mic,
  Music,
  Scissors,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { AgentCanCut } from '../agent/AgentSetup.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { musicPath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { EpisodePreview } from '../preview/EpisodePreview.tsx';
import type { PreviewPlayer } from '../preview/player.ts';
import { usePlayingShot } from '../preview/usePreviewPlayer.ts';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page, Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink, IconButton } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { CutInspector } from './CutInspector.tsx';
import { CutTrack } from './CutTrack.tsx';
import { type CutRow, useCutting } from './useCutting.ts';
import './cut.css';

/** 照歌切：对着歌的段落、小节、人声和歌词，定每个镜头从第几秒到第几秒，见 docs/mv.md。 */
export function CutPage() {
  const { id = '' } = useParams();
  const url = `/api/episodes/${encodeURIComponent(id)}/song-cut`;
  const { state, reload } = useLoad<SongCut>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Cut key={loaded.episodeId} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

function Cut({ loaded, url }: { loaded: SongCut; url: string }) {
  const { latest, read, refresh, problem, accept } = useLatest(loaded, url);
  const { episodeId, work } = latest;
  useEnterWork(work.id, episodeId);
  useKeepFresh(
    read,
    changesInEpisode(work.id, episodeId, 'works', 'settings', 'shots', 'jobs', 'choices', 'final'),
    { loaded },
  );
  const cutting = useCutting(latest, accept);
  const { song } = latest;
  const timing = song?.timing ?? null;
  if (!song || !timing) return <NotYet cut={latest} />;
  return (
    <Ready
      // 换了一首歌，时间线整个不一样。
      key={song.mediaId}
      cut={latest}
      song={song}
      timing={timing}
      cutting={cutting}
      problem={<RefreshProblem problem={problem} refresh={refresh} />}
    />
  );
}

const isOff = (picture: TimelineShot['picture'] | undefined) =>
  picture?.kind === 'video' && picture.expired;

/** 还不能切：没有选歌，或者歌还没有对过歌词。 */
function NotYet({ cut: { work, song } }: { cut: SongCut }) {
  return (
    <Page title="照歌切">
      <EmptyState
        icon={Music}
        action={
          <ButtonLink to={musicPath(work.id)} variant="primary" icon={Music}>
            {song ? '去对歌词' : '去选歌'}
          </ButtonLink>
        }
      >
        {song
          ? `“${song.name}”还没有对过歌词，不知道哪里在唱什么，还不能照着它切。`
          : '还没有选歌。MV 的镜头照着歌切，先选好一首。'}
      </EmptyState>
    </Page>
  );
}

function Ready({
  cut,
  song,
  timing,
  cutting,
  problem,
}: {
  cut: SongCut;
  song: NonNullable<SongCut['song']>;
  timing: SongTiming;
  cutting: ReturnType<typeof useCutting>;
  problem: React.ReactNode;
}) {
  const { episodeId, work, timeline } = cut;
  const { rows, list, change, preview } = cutting;
  const [params, setParams] = useSearchParams();
  const chosen = params.get('shot');
  const selectedId = rows.some(({ id }) => id === chosen) ? chosen : (rows[0]?.id ?? null);
  const select = useCallback(
    (id: string) => void setParams({ shot: id }, { replace: true }),
    [setParams],
  );
  const [player, setPlayer] = useState<PreviewPlayer | null>(null);
  const isPlaying = usePlayingShot() !== null;
  const [zoom, setZoom] = useState(1);
  const confirm = useConfirm();
  const index = rows.findIndex(({ id }) => id === selectedId);
  const selected = rows[index];
  const frameRate = timeline?.frameRate ?? DEFAULT_FRAME_RATE;
  const pictures = useMemo(
    () => new Map(timeline?.shots.map(({ shotId, picture }) => [shotId, picture])),
    [timeline],
  );
  /** 选中了就从它的开头看。页面里的时间条和预演是同一份。 */
  const choose = (id: string) => {
    select(id);
    const row = rows.find((one) => one.id === id);
    if (row) player?.seek(row.startMs);
  };
  const moved = (at: number, startMs: number) =>
    list.map((one, position) => (position === at ? { ...one, startMs } : one));
  /** 拖之前的那一版，不拖了就回到它。 */
  const dragged = useRef<CutShotInput[] | null>(null);
  const drag = (at: number, startMs: number | null) => {
    if (startMs === null) {
      if (dragged.current) preview(cutting.isSaving ? dragged.current : null);
      dragged.current = null;
      return;
    }
    dragged.current ??= list;
    preview(moved(at, startMs));
  };
  const move = (at: number, startMs: number, soft = false) => {
    dragged.current = null;
    change(moved(at, startMs), { soft });
  };

  /** 程序照歌词先切一版。只有一个人的，有词的镜头先写他在唱。 */
  const draft = () => {
    const [only, ...others] = cut.characters;
    const starts = draftStarts(timing);
    change(
      starts.map((startMs, at) => {
        const span = { startMs, endMs: starts[at + 1] ?? song.durationMs };
        const isSung = only && others.length === 0 && sungIn(span, timing).length > 0;
        return {
          ...{ id: crypto.randomUUID(), startMs, locationId: null, content: {} },
          singerId: isSung ? only.id : null,
        };
      }),
    );
  };
  async function startOver() {
    const made = rows.filter(({ videos, isBusy }) => videos > 0 || isBusy);
    const isSure = await confirm({
      title: '重新切一版？',
      body: `现在的 ${rows.length} 个镜头都会去掉，换成程序照歌词切的一版，写过的画面也没有了。${
        made.length > 0 ? `其中 ${made.length} 个拍过。` : ''
      }不满意可以撤销，写过的和拍过的都会一起回来。`,
      confirm: '重新切',
      danger: true,
    });
    if (isSure) draft();
  }

  /** 从播放头拆开，离句子或者小节线很近的就切在那里。 */
  const at = usePosition(player);
  const splitMs = useMemo(() => {
    if (!selected) return null;
    const near = closest(snapPointsOf(timing), at, 120) ?? at;
    // 离头尾太近的，拆开就不到一秒，改从中间拆。
    const isInside = at - selected.startMs >= SPAN_MIN_MS && selected.endMs - at >= SPAN_MIN_MS;
    const middle = Math.round((selected.startMs + selected.endMs) / 2);
    const startMs = isInside ? near : (closest(snapPointsOf(timing), middle, 2000) ?? middle);
    const starts = [selected.startMs, startMs];
    return cutProblem([0, startMs - selected.startMs], selected.endMs - selected.startMs) ===
      null && starts[0] !== starts[1]
      ? { startMs: Math.round(startMs), isHere: isInside }
      : null;
  }, [selected, timing, at]);
  const split = () => {
    if (!selected || !splitMs) return;
    const { singerId, locationId } = selected;
    const shot = cut.shots.find(({ id }) => id === selected.id);
    const added = {
      ...{ id: crypto.randomUUID(), startMs: splitMs.startMs, singerId, locationId },
      // 自动加进画面的那个人不抄：新的这一半也会自动加，换人时才能一起换掉。
      content: {
        ...{ action: selected.action, size: selected.size },
        cast: (shot?.cast ?? []).filter(
          ({ characterId }) => !shot?.isCastAdded || characterId !== shot.singerId,
        ),
      },
    };
    change([...list.slice(0, index + 1), added, ...list.slice(index + 1)]);
    select(added.id);
  };
  async function join() {
    const next = rows[index + 1];
    if (!selected || !next) return;
    // 留下拍过的那一个，两个都拍过的留前面的。
    const [kept, gone] =
      hasVideo(next) && !hasVideo(selected) ? [next, selected] : [selected, next];
    if (hasVideo(gone)) {
      const isSure = await confirm({
        title: `把镜头 ${selected.number} 和 ${next.number} 合起来？`,
        body: `镜头 ${gone.number} 拍过，合起来之后只用镜头 ${kept.number} 的。撤销的话，它和视频都会回来。`,
        confirm: '合起来',
        danger: true,
      });
      if (!isSure) return;
    }
    change(
      list.flatMap((one) =>
        one.id === gone.id ? [] : one.id === kept.id ? { ...one, startMs: selected.startMs } : one,
      ),
    );
    select(kept.id);
  }

  /** 改完之后，要去掉的镜头又写过、拍过的先问：撤销之后就没有了。 */
  async function undo() {
    const { touched } = cutting;
    if (touched.length > 0) {
      const isSure = await confirm({
        title: '撤销这一步？',
        body: `撤销会去掉镜头 ${touched.join('、')}，它之后又写过或者拍过，去掉之后找不回来。`,
        confirm: '仍然撤销',
        danger: true,
      });
      if (!isSure) return;
    }
    cutting.undo();
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || target.closest('input, textarea, [role="dialog"]')) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (cutting.canUndo) void undo();
    } else if (event.key === ' ' && target.closest('.cut-track')) {
      event.preventDefault();
      player?.toggle();
    }
  };

  if (rows.length === 0) {
    return (
      <Page title="照歌切">
        {problem}
        <EmptyState
          icon={Scissors}
          action={
            <Button variant="primary" icon={Scissors} disabled={cutting.isSaving} onClick={draft}>
              照歌词先切一版
            </Button>
          }
        >
          “{song.name}
          ”选好了。先照每句歌词和小节线切一版，再在上面改：拖切点、拆开、合起来，写拍什么、谁在唱。
        </EmptyState>
        <AgentCanCut />
        <CutProblem cutting={cutting} />
      </Page>
    );
  }
  const sung = rows.filter(({ singerId }) => singerId).length;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 只接住里面没有人要的快捷键
    <div className="workspace cut-workspace" onKeyDown={onKeyDown}>
      <Workspace
        title="照歌切"
        inspectorLabel="选中的镜头"
        inspector={
          selected && (
            <CutInspector
              key={selected.id}
              cut={cut}
              timing={timing}
              row={selected}
              splitMs={splitMs}
              canJoin={index < rows.length - 1}
              isOff={isOff(pictures.get(selected.id))}
              onChange={(changes) =>
                change(list.map((one) => (one.id === selected.id ? { ...one, ...changes } : one)))
              }
              onSplit={split}
              onJoin={() => void join()}
              onStartOver={() => void startOver()}
            />
          )
        }
        footer={
          <CutTrack
            song={song}
            timing={timing}
            rows={rows}
            pictures={pictures}
            aspectRatio={timeline?.aspectRatio ?? '16:9'}
            frameRate={frameRate}
            zoom={zoom}
            selectedId={selectedId}
            player={player}
            isPlaying={isPlaying}
            onSelect={choose}
            onDrag={drag}
            onMove={move}
          />
        }
      >
        <h1 className="visually-hidden">照歌切：{song.name}</h1>
        {problem}
        <CutProblem cutting={cutting} />
        {timeline && (
          <EpisodePreview
            episodeId={episodeId}
            timeline={timeline}
            currentShotId={selectedId}
            onShotChange={select}
            variant="cut"
            revision={String(cut.version)}
            onPlayer={setPlayer}
            beside={
              <div className="cut-state">
                <span className="muted cut-bar">
                  {timing.bpm && `${Math.round(timing.bpm)} BPM，`}第{' '}
                  {barAt(timing.downbeats, at + 1)} 小节
                </span>
                <Badge tone="ok" icon={Mic}>
                  唱的 {sung} 个
                </Badge>
                <Badge>不唱的 {rows.length - sung} 个</Badge>
                <span className="cut-saved" role="status">
                  {cutting.unsure ? (
                    <Badge tone="warn">还没有存上</Badge>
                  ) : cutting.isSaving ? (
                    <Badge>正在存…</Badge>
                  ) : (
                    <Badge tone="ok" icon={CircleCheck}>
                      从头到尾接上了
                    </Badge>
                  )}
                </span>
                <IconButton
                  unlocked
                  icon={ZoomOut}
                  size="small"
                  label="时间线缩小"
                  disabled={zoom <= 1}
                  onClick={() => setZoom(zoom / 2)}
                />
                <IconButton
                  unlocked
                  icon={ZoomIn}
                  size="small"
                  label="时间线放大"
                  disabled={zoom >= 8}
                  onClick={() => setZoom(zoom * 2)}
                />
                <Button
                  size="small"
                  icon={Undo2}
                  disabled={!cutting.canUndo}
                  onClick={() => void undo()}
                >
                  撤销
                </Button>
                <ButtonLink
                  to={`/works/${work.id}/settings`}
                  variant="primary"
                  size="small"
                  icon={ArrowRight}
                  className="icon-end"
                >
                  去做设定
                </ButtonLink>
              </div>
            }
          />
        )}
      </Workspace>
    </div>
  );
}

const hasVideo = ({ videos, isBusy }: CutRow) => videos > 0 || isBusy;

function CutProblem({
  cutting: { problem, unsure, retry },
}: {
  cutting: ReturnType<typeof useCutting>;
}) {
  if (!problem) return null;
  return (
    <div className="cut-problem">
      <Problem text={problem}>
        {unsure && (
          <Button size="small" onClick={retry}>
            再试一次
          </Button>
        )}
      </Problem>
    </div>
  );
}

/** 播放头在哪里，约十分之一秒更新一次，给文字用。 */
function usePosition(player: PreviewPlayer | null): number {
  const [at, setAt] = useState(0);
  useEffect(() => player?.onTick((ms) => setAt(Math.round(ms / 100) * 100)), [player]);
  return at;
}
