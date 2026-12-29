import {
  ACTIVE_STATUSES,
  ATTENTION_STATUSES,
  activityOf,
  type Character,
  type Job,
  type Segment,
  type SegmentPreview,
  type Shot,
  type ShotJobs,
  type VideoModelOption,
  type WorkSettings,
} from '@green-fruit/shared';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { JumpContext, moveTo } from '../jump.ts';
import { LoadedView } from '../LoadedView.tsx';
import { type PriceMemory, PriceMemoryContext } from '../PriceHold.tsx';
import { type ShotForm, toShotChanges, toShotForm } from '../ShotFields.tsx';
import { hasJustActed } from '../ui/movement.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { useRefreshOnReturn } from '../useRefreshOnReturn.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { UnsavedTab } from './UnsavedTab.tsx';

export const SHOT_TABS = ['content', 'generate', 'records'] as const;
export type ShotTab = (typeof SHOT_TABS)[number];

export interface BlockingForm {
  blocking: string;
}

/** 人在这里改过的、会影响价格的内容。用来分清新的价格是自己改出来的，还是别处变了。 */
export interface OwnChanges {
  /** 亲手选的视频模型。别处又换掉之后就不算了，为 null。 */
  videoModel: string | null;
  /** 一共把时长加了多少，减少的是负数。 */
  addedMs: number;
}
/** 第几次在这里保存或换模型，以及一共改了什么。每次选模型都是新的一份 pick。 */
interface Saves {
  count: number;
  pick: { videoModel: string } | null;
  addedMs: number;
}

interface ShotContext {
  /** 最近一次保存的内容。正在改的在 editor.form 里。 */
  shot: Shot;
  characters: Character[];
  editor: ReturnType<typeof useVersionedForm<Shot, ShotForm>>;
  /** 开场站位属于生成段，和镜头分开保存。 */
  blocking: ReturnType<typeof useVersionedForm<Segment, BlockingForm>>;
  /** 画面、台词或站位有没保存的改动。 */
  unsaved: boolean;
  jobs: ShotJobs;
  preview: SegmentPreview;
  models: VideoModelOption[];
  /** 正在进行的视频任务，好了会多一个候选。 */
  running: readonly Job[];
  /** 上一次生成还等人处理。 */
  unsettled: Job | undefined;
  /** 没有读到最新的任务或报价时的原因。这时不能提交会花钱的请求。 */
  stale: string;
  /**
   * 报价是按第几次在这里保存的内容算的。自己刚改过，价格跟着变，不用再问。为 null 时正在按刚保存的重新算，
   * 还不能提交。
   */
  quoted: number | null;
  /** 现在的报价里，有多少是在这里改出来的。 */
  own: OwnChanges;
  /** 在这里换了视频模型，和保存内容一样，要重新算价格。 */
  onPicked: (videoModel: string) => void;
  /** 重新读取任务和报价，返回有没有真的读到。 */
  read: () => Promise<boolean>;
  refresh: () => Promise<void>;
  /** 整个重新读取，没保存的内容会丢。合成一段或拆开之后用：站位、候选和报价都换成另一段的了。 */
  reload: () => void;
  tab: ShotTab;
  /** 换一个标签。画面和台词还没保存时先问。 */
  openTab: (tab: ShotTab) => void;
}
const Context = createContext<ShotContext | null>(null);

export function useShot(): ShotContext {
  const value = useContext(Context);
  if (!value) throw new Error('外面缺少 ShotProvider');
  return value;
}

interface Props {
  shotId: string;
  /** 现在打开的标签。换镜头时留着，所以由外面记。 */
  tab: ShotTab;
  onTab: (tab: ShotTab) => void;
  children: ReactNode;
}

/** 一个镜头的全部内容：读取、保存、刷新都在这里。右边一栏和中间的候选看到的是同一份。 */
export function ShotProvider(props: Props) {
  // 换镜头时下面整块重建，看过的价格记在这里：页面自己换的，付费按钮要停住；人自己换的，当成第一次看到。
  const price: PriceMemory = useRef(null);
  const { shotId } = props;
  const before = useRef(shotId);
  useEffect(() => {
    if (before.current === shotId) return;
    before.current = shotId;
    if (hasJustActed()) price.current = null;
  }, [shotId]);
  const { state, reload } = useLoad<Shot>(`/api/shots/${encodeURIComponent(props.shotId)}`);
  /** 人在这里合成一段或拆开之后才会用，新的价格是自己改出来的。 */
  const reloadByPerson = useCallback(() => {
    price.current = null;
    reload();
  }, [reload]);
  return (
    <PriceMemoryContext value={price}>
      <LoadedView state={state} reload={reload}>
        {(shot) => (
          <WithRest
            key={`${shot.id} ${shot.segment.id}`}
            {...props}
            loaded={shot}
            reload={reloadByPerson}
          />
        )}
      </LoadedView>
    </PriceMemoryContext>
  );
}

function WithRest({ loaded, ...props }: Props & { loaded: Shot; reload: () => void }) {
  const urls = {
    jobs: `/api/shots/${loaded.id}/jobs`,
    preview: `/api/segments/${loaded.segment.id}/preview`,
  };
  const settings = useLoad<WorkSettings>(`/api/works/${loaded.work.id}/settings`);
  const jobs = useLoad<ShotJobs>(urls.jobs);
  const preview = useLoad<SegmentPreview>(urls.preview);
  const models = useLoad<VideoModelOption[]>('/api/video-models');
  return (
    <LoadedView {...settings}>
      {({ characters }) => (
        <LoadedView {...jobs}>
          {(loadedJobs) => (
            <LoadedView {...preview}>
              {(loadedPreview) => (
                <LoadedView {...models}>
                  {(loadedModels) => (
                    <Ready
                      {...props}
                      urls={urls}
                      loaded={{
                        shot: loaded,
                        characters,
                        jobs: loadedJobs,
                        preview: loadedPreview,
                        models: loadedModels,
                      }}
                    />
                  )}
                </LoadedView>
              )}
            </LoadedView>
          )}
        </LoadedView>
      )}
    </LoadedView>
  );
}

function Ready({
  loaded,
  urls,
  reload,
  tab,
  onTab,
  children,
}: Omit<Props, 'shotId'> & {
  reload: () => void;
  loaded: Pick<ShotContext, 'shot' | 'characters' | 'jobs' | 'preview' | 'models'>;
  urls: { jobs: string; preview: string };
}) {
  const { characters, models } = loaded;
  /** 每次在这里保存或换模型之后，重新检查。 */
  const [saves, setSaves] = useState<Saves>({ count: 0, pick: null, addedMs: 0 });
  /** 没有存上，多半是别处先改过。也要重新检查，但新的价格不是在这里改出来的。 */
  const [refusals, setRefusals] = useState(0);
  const countSave = (addedMs = 0) =>
    setSaves((now) => ({ ...now, count: now.count + 1, addedMs: now.addedMs + addedMs }));
  const onPicked = (videoModel: string) =>
    setSaves((now) => ({ ...now, count: now.count + 1, pick: { videoModel } }));
  const save = async <T,>(url: string, body: object, addedMs = 0): Promise<T> => {
    try {
      const saved = await api<T>('PATCH', url, { body });
      countSave(addedMs);
      return saved;
    } catch (error) {
      // 没收到回答的，可能已经存上了。存没存上还不知道，所以改了多少先不算。
      if (error instanceof ApiFailure && error.uncertain) countSave();
      else setRefusals((count) => count + 1);
      throw error;
    }
  };
  const editor: ReturnType<typeof useVersionedForm<Shot, ShotForm>> = useVersionedForm({
    loaded: loaded.shot,
    toForm: toShotForm,
    toChanges: toShotChanges,
    send: (body: { version: number; saveId: string; durationMs?: number }) => {
      const { durationMs = editor.saved.durationMs } = body;
      return save(`/api/shots/${loaded.shot.id}`, body, durationMs - editor.saved.durationMs);
    },
  });
  const blocking = useVersionedForm<Segment, BlockingForm>({
    loaded: loaded.shot.segment,
    toForm: (segment) => ({ blocking: segment.blocking }),
    toChanges: (form, saved) => {
      const next = form.blocking.trim();
      return { changes: next === saved.blocking ? {} : { blocking: next } };
    },
    send: (body) => save(`/api/segments/${loaded.shot.segment.id}`, body),
  });
  const unsaved = editor.changed || blocking.changed;

  const { read, refresh, stale, quoted, own, jobs, preview } = useProduction(loaded, urls, {
    saves,
    refusals,
  });
  const videos = jobs.jobs.filter((job) => job.kind === 'video');
  const { asking, openTab, jump, settle } = useShotTabs({
    shotId: loaded.shot.id,
    tab,
    onTab,
    unsaved,
  });

  const value: ShotContext = {
    shot: editor.saved,
    characters,
    editor,
    blocking,
    unsaved,
    jobs,
    preview,
    models,
    running: videos.filter((job) => ACTIVE_STATUSES.includes(job.status)),
    unsettled: videos.find((job) => ATTENTION_STATUSES.includes(job.status)),
    stale,
    quoted,
    own,
    onPicked,
    read,
    refresh,
    reload,
    tab,
    openTab,
  };
  return (
    <Context value={value}>
      <JumpContext value={jump}>
        {children}
        <UnsavedTab
          open={asking !== null}
          editors={[editor, blocking]}
          movesFocus={asking?.id != null}
          onSettled={settle}
        />
      </JumpContext>
    </Context>
  );
}

/** 任务和报价，一直保持最新。 */
function useProduction(
  loaded: Pick<ShotContext, 'jobs' | 'preview'>,
  urls: { jobs: string; preview: string },
  { saves, refusals }: { saves: Saves; refusals: number },
) {
  const jobs = useLatest(loaded.jobs, urls.jobs);
  const preview = useLatest(loaded.preview, urls.preview);
  const { refresh: refreshJobs, read: readJobs } = jobs;
  const { read: readLatestPreview } = preview;
  const now = useRef(saves);
  useLayoutEffect(() => {
    now.current = saves;
  }, [saves]);
  const [quote, setQuote] = useState(saves);
  /** 真的读到了，才算按那次保存的内容算过。 */
  const readPreview = useCallback(async () => {
    const saved = now.current;
    const isRead = await readLatestPreview();
    if (isRead) setQuote((before) => (saved.count >= before.count ? saved : before));
    return isRead;
  }, [readLatestPreview]);
  // 亲手选的模型，报价里又不是它了，就是别处换掉的。之后再变回来，也不是在这里选的。
  const { pick } = quote;
  const [replaced, setReplaced] = useState<Saves['pick']>(null);
  const isReplaced = pick !== null && pick.videoModel !== preview.latest.videoModel;
  if (isReplaced && replaced !== pick) setReplaced(pick);
  // 保存后，有了新的配音，或者视频任务有了结果，报价和检查都会变。
  const takes = jobs.latest.lines
    .map((line) => [line.take?.mediaId, line.takes[0]?.jobId].join())
    .join();
  const unfinished = jobs.latest.jobs.filter((job) => ACTIVE_STATUSES.includes(job.status)).length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 这几项变化表示要重新读取
  useEffect(() => {
    void readPreview();
  }, [readPreview, saves, refusals, takes, unfinished]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 这几项变化表示要重新读取
  useEffect(() => {
    void refreshJobs();
  }, [refreshJobs, saves, refusals]);
  usePolling(activityOf(jobs.latest.jobs), refreshJobs);

  const read = useCallback(async () => {
    const results = await Promise.all([readJobs(), readPreview()]);
    return results.every(Boolean);
  }, [readJobs, readPreview]);
  const refresh = useCallback(async () => {
    await read();
  }, [read]);
  useRefreshOnReturn(refresh);
  return {
    jobs: jobs.latest,
    preview: preview.latest,
    stale: jobs.problem || preview.problem,
    quoted: quote.count === saves.count ? quote.count : null,
    own: {
      videoModel: pick && !isReplaced && replaced !== pick ? pick.videoModel : null,
      addedMs: quote.addedMs,
    },
    read,
    refresh,
  };
}

/** 要去的标签，以及打开之后移到哪里。 */
interface Destination {
  tab: ShotTab;
  id: string | null;
}

function useShotTabs({
  shotId,
  tab,
  onTab,
  unsaved,
}: {
  shotId: string;
  tab: ShotTab;
  onTab: (tab: ShotTab) => void;
  unsaved: boolean;
}) {
  const [asking, setAsking] = useState<Destination | null>(null);
  /** 标签打开之后要移过去的地方。每次都是新的一份，所以同一个地方可以去两次。 */
  const [target, setTarget] = useState<{ id: string; isNewTab: boolean } | null>(null);
  const navigate = useNavigate();

  const go = useCallback(
    ({ tab: next, id }: Destination) => {
      const isNewTab = !(id && document.getElementById(id)?.checkVisibility());
      onTab(next);
      if (id) setTarget({ id, isNewTab });
    },
    [onTab],
  );
  const open = useCallback(
    (next: Destination) => {
      if (unsaved && tab === 'content' && next.tab !== 'content') setAsking(next);
      else go(next);
    },
    [unsaved, tab, go],
  );
  const jump = useCallback(
    (id: string) => {
      const element = document.getElementById(id);
      const panel = element?.closest<HTMLElement>('[data-tab]');
      if (panel) return open({ tab: panel.dataset.tab as ShotTab, id });
      if (element) return moveTo(element);
      // 只有右边一栏的地方（画布）没有候选，去这个镜头自己的页面看。
      void navigate(`/shots/${shotId}#${id}`);
    },
    [open, navigate, shotId],
  );
  useEffect(() => {
    if (!target) return;
    // 刚打开的标签比原来的短时，浏览器会先把滚动条挪回来，慢慢滚的就被打断了，停在看不到的地方。
    moveTo(document.getElementById(target.id), target.isNewTab ? 'instant' : 'smooth');
  }, [target]);

  // 从别处点“有任务等你处理”过来时，直接打开那一条。
  const { hash } = useLocation();
  useEffect(() => {
    const id = decodeURIComponent(hash.slice(1));
    const panel = id && document.getElementById(id)?.closest<HTMLElement>('[data-tab]');
    if (panel) go({ tab: panel.dataset.tab as ShotTab, id });
  }, [hash, go]);

  /** 问过之后：换过去，或者留在这里。 */
  const settle = useCallback(
    (leave: boolean) => {
      if (leave && asking) go(asking);
      setAsking(null);
    },
    [asking, go],
  );
  return useMemo(
    () => ({
      asking,
      openTab: (next: ShotTab) => open({ tab: next, id: null }),
      jump,
      settle,
    }),
    [asking, open, jump, settle],
  );
}
