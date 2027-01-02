import {
  ACTIVE_STATUSES,
  ATTENTION_STATUSES,
  type Character,
  isPaused,
  type Job,
  type OpenedSegmentPreview,
  type Segment,
  type Shot,
  type ShotJobs,
  type ShotTab,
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
import { LoadedView, LoadFailure } from '../LoadedView.tsx';
import { type PriceMemory, PriceMemoryContext } from '../PriceHold.tsx';
import { type ShotForm, toShotChanges, toShotForm } from '../ShotFields.tsx';
import { usePlace } from '../shell/place.tsx';
import { hasJustActed } from '../ui/movement.ts';
import { useUnsaved } from '../unsaved.tsx';
import { useActivity } from '../useActivity.ts';
import { changesInEpisode, changesInWork, changesOf, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { usePolling } from '../usePolling.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { useViewedShot } from '../viewing.ts';
import { ReportUnsaved } from './UnsavedShot.tsx';
import { UnsavedTab } from './UnsavedTab.tsx';
import {
  jobsUrl,
  MODELS_URL,
  previewUrl,
  type ShotData,
  settingsUrl,
  shotUrl,
  useShotData,
} from './useShotData.ts';

export type { ShotTab };

export interface BlockingForm {
  blocking: string;
}

/** 人在这里改过的、会影响价格的内容。用来分清新的价格是自己改出来的，还是别处变了。 */
export interface OwnChanges {
  /** 亲手选的视频模型。别处又换掉之后就不算了，为 null。 */
  videoModel: string | null;
  /** 在这里填的时长。别处又改掉之后就不算了，为 null。 */
  durationMs: number | null;
}
/** 第几次在这里保存或换模型。每次选模型、填时长都是新的一份。 */
interface Saves {
  count: number;
  pick: { videoModel: string } | null;
  filled: { durationMs: number } | null;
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
  /** 任务、报价和模型列表。没有读到的是 null，画面和台词照样能改，要用到它的地方显示 NotRead。 */
  jobs: ShotJobs | null;
  preview: OpenedSegmentPreview | null;
  models: VideoModelOption[] | null;
  /** 正在进行的视频任务，好了会多一个候选。停着的不在里面。 */
  running: readonly Job[];
  /** 停着的视频任务：等不到，要人充值、确认或者取消。 */
  paused: readonly Job[];
  /** 上一次生成还等人处理。 */
  unsettled: Job | undefined;
  /** 没有读到最新的任务或报价时的原因。这时不能提交会花钱的请求。 */
  stale: string;
  /** 任务、报价或模型列表没有读到的原因。 */
  failure: string;
  /**
   * 报价是按第几次在这里保存的内容算的。自己刚改过，价格跟着变，不用再问。为 null 时正在按刚保存的重新算，
   * 还不能提交。
   */
  quoted: number | null;
  /** 同上，说的是配音的报价。 */
  speechQuoted: number | null;
  /** 现在的报价里，有多少是在这里改出来的。 */
  own: OwnChanges;
  /** 在这里换了视频模型，和保存内容一样，要重新算价格。 */
  onPicked: (videoModel: string) => void;
  /** 重新读取任务和报价，返回有没有真的读到。 */
  read: () => Promise<boolean>;
  refresh: () => Promise<void>;
  /** 人在这里改了分法之后用：连镜头一起重新读取，表单也从头开始。 */
  reload: () => void;
  /** 分法在别处改过，换成最新的。新的价格不是在这里改出来的，付费按钮还要先停住。 */
  renew: () => void;
  /** 同上，写了还没保存的都留着，仍然没有保存。 */
  renewWithDraft: () => void;
  /** 带着写的站位换过来时，新的这一段原来写的站位。没有或者一样时为空。 */
  replacedBlocking: string;
  /** 在别的窗口合成了一段或拆开了，眼前的还是原来的分法。换成新的要由人来点，付费按钮不能自己变。 */
  isOutdated: boolean;
  /** 正在换到另一个镜头，眼前的还是上一个。 */
  isLeaving: boolean;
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

/** 只在已经读到任务的地方用，例如候选。 */
export function useJobs(): ShotJobs {
  const { jobs } = useShot();
  if (!jobs) throw new Error('还没有读到任务');
  return jobs;
}

/** 这里要用的任务、报价或模型列表没有读到。重试时，右边正在写的内容不受影响。 */
export function NotRead() {
  const { failure, refresh } = useShot();
  return <LoadFailure failure={{ message: failure }} reload={() => void refresh()} />;
}

/** 配音看过的价格。和生成视频的不是同一份，也记在不会重建的地方。 */
const SpeechMemoryContext = createContext<PriceMemory | null>(null);
export const useSpeechMemory = () => useContext(SpeechMemoryContext);

interface Props {
  shotId: string;
  /** 现在打开的标签。换镜头时留着，所以由外面记。 */
  tab: ShotTab;
  onTab: (tab: ShotTab) => void;
  children: ReactNode;
}

/** 换成最新的分法时带过去的、还没保存的内容。 */
interface Draft {
  shotId: string;
  /** 写的时候看到的镜头。以它为准，别人也改过的话，保存时照常提示冲突。 */
  shot: Shot;
  form: ShotForm;
  /** 没有改过站位时为 null，用新的那一段的。 */
  blocking: BlockingForm | null;
}

/** 一个镜头的全部内容：读取、保存、刷新都在这里。右边一栏和中间的候选看到的是同一份。 */
export function ShotProvider({ shotId, ...props }: Props) {
  // 换镜头时下面整块重建，看过的价格记在这里：页面自己换的，付费按钮要停住；人自己换的，当成第一次看到。
  const price: PriceMemory = useRef(null);
  const speechPrice: PriceMemory = useRef(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // 换过来时没有读到，表单已经不在了，写的只剩这一份，离开之前也要问。
  useUnsaved(draft !== null);
  const before = useRef(shotId);
  useEffect(() => {
    if (before.current === shotId) return;
    before.current = shotId;
    setDraft(null);
    if (hasJustActed()) {
      price.current = null;
      speechPrice.current = null;
    }
  }, [shotId]);
  useViewedShot(shotId, props.tab);
  const { state, latest, reload } = useShotData(shotId);
  const renew = useCallback(
    (next: Draft | null) => {
      setDraft(next);
      reload();
    },
    [reload],
  );
  // 换过来之后，写的已经在新的表单里了。
  const isReady = state.status === 'ready';
  useEffect(() => {
    if (isReady) setDraft(null);
  }, [isReady]);
  /** 人在这里合成一段或拆开之后才会用，新的价格是自己改出来的。 */
  const reloadByPerson = useCallback(() => {
    price.current = null;
    renew(null);
  }, [renew]);
  // 换镜头时先留着上一个，读好了再一起换过来，不会闪一下空白。这时它不接受操作。
  const isLeaving = state.status === 'loading';
  const data = isReady ? state.data : isLeaving ? latest : null;
  return (
    <PriceMemoryContext value={price}>
      <SpeechMemoryContext value={speechPrice}>
        {data ? (
          <Ready
            // 合成一段或拆开之后，站位和候选都换了，重新来过。
            key={`${data.shot.id} ${data.shot.segment.id}`}
            {...props}
            loaded={data}
            draft={draft?.shotId === data.shot.id ? draft : null}
            isLeaving={isLeaving}
            reload={reloadByPerson}
            renew={renew}
          />
        ) : (
          <LoadedView state={state} reload={reload}>
            {() => null}
          </LoadedView>
        )}
      </SpeechMemoryContext>
    </PriceMemoryContext>
  );
}

function Ready({
  loaded,
  draft,
  isLeaving,
  reload,
  renew,
  tab,
  onTab,
  children,
}: Omit<Props, 'shotId'> & {
  loaded: ShotData;
  /** 正在换到另一个镜头。 */
  isLeaving: boolean;
  /** 只在刚换过来时用一次。 */
  draft: Draft | null;
  reload: () => void;
  renew: (draft: Draft | null) => void;
}) {
  /** 每次在这里保存或换模型之后，重新算价格。 */
  const [saves, setSaves] = useState<Saves>({ count: 0, pick: null, filled: null });
  const countSave = (own: Partial<Saves> = {}) =>
    setSaves((now) => ({ ...now, ...own, count: now.count + 1 }));
  const onPicked = (videoModel: string) => countSave({ pick: { videoModel } });
  /** 没收到回答的保存里填的时长，按保存的编号记。之后弄清真的存上了，才算是在这里填的。 */
  const unanswered = useRef(new Map<string, Partial<Saves>>());
  const save = async <T,>(
    url: string,
    body: { saveId: string },
    own: Partial<Saves> = {},
  ): Promise<T> => {
    try {
      const saved = await api<T>('PATCH', url, { body });
      countSave(own);
      return saved;
    } catch (error) {
      // 没收到回答的，可能已经存上了。没有存上的，多半是别处先改过，新的价格不是在这里改出来的，不能算。
      if (error instanceof ApiFailure && error.uncertain) {
        unanswered.current.set(body.saveId, own);
        countSave();
      }
      throw error;
    }
  };
  const editor = useVersionedForm<Shot, ShotForm>({
    loaded: draft?.shot ?? loaded.shot,
    draft: draft?.form,
    toForm: toShotForm,
    toChanges: toShotChanges,
    send: (body: { version: number; saveId: string; durationMs?: number }) => {
      const { durationMs } = body;
      const own = durationMs === undefined ? {} : { filled: { durationMs } };
      return save(`/api/shots/${loaded.shot.id}`, body, own);
    },
  });
  const { saveId } = editor.saved;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在换成另一次保存的内容时看
  useEffect(() => {
    const own = unanswered.current.get(saveId);
    if (!own) return;
    unanswered.current.clear();
    countSave(own);
  }, [saveId]);
  const blocking = useVersionedForm<Segment, BlockingForm>({
    loaded: loaded.shot.segment,
    draft: draft?.blocking ?? undefined,
    toForm: (segment) => ({ blocking: segment.blocking }),
    toChanges: (form, saved) => {
      const next = form.blocking.trim();
      return { changes: next === saved.blocking ? {} : { blocking: next } };
    },
    send: (body) => save(`/api/segments/${loaded.shot.segment.id}`, body),
  });
  const unsaved = editor.changed || blocking.changed;

  const production = useProduction(loaded, saves);
  const { read, refresh, stale, failure, quoted, speechQuoted, own } = production;
  const { jobs, preview, models, latest, characters } = production;
  // 在别处改过、这里没有写到一半的，直接换成最新的。
  const isOutdated = latest.segment.id !== loaded.shot.segment.id;
  useEffect(() => {
    editor.adopt(latest);
    if (!isOutdated) blocking.adopt(latest.segment);
  });
  const [replacedBlocking] = useState(() => {
    const { blocking: own } = loaded.shot.segment;
    return draft?.blocking && own !== draft.blocking.blocking.trim() ? own : '';
  });
  const renewWithDraft = () =>
    renew({
      shotId: loaded.shot.id,
      shot: editor.saved,
      form: editor.form,
      blocking: blocking.changed ? blocking.form : null,
    });
  const videos = jobs?.jobs.filter((job) => job.kind === 'video') ?? [];
  const { asking, openTab, jump, settle } = useShotTabs({
    shotId: loaded.shot.id,
    tab,
    onTab,
    unsaved,
  });

  const value: ShotContext = {
    shot: isOutdated ? editor.saved : withSurroundings(editor.saved, latest),
    characters,
    editor,
    blocking,
    unsaved,
    jobs,
    preview,
    models,
    running: videos.filter((job) => ACTIVE_STATUSES.includes(job.status) && !isPaused(job)),
    paused: videos.filter(isPaused),
    unsettled: videos.find((job) => ATTENTION_STATUSES.includes(job.status)),
    stale: isOutdated ? '这个镜头的分法在别处改过了' : stale,
    failure,
    quoted,
    speechQuoted,
    own,
    onPicked,
    read,
    refresh,
    reload,
    renew: () => renew(null),
    renewWithDraft,
    replacedBlocking,
    isOutdated: isOutdated && !isLeaving,
    isLeaving,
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
        <ReportUnsaved shot={editor.saved} editors={[editor, blocking]} />
      </JumpContext>
    </Context>
  );
}

/** 镜头自己的内容以保存过的为准，周围的（场、前后镜头、怎么分段）用刚读到的。 */
const withSurroundings = (saved: Shot, latest: Shot): Shot => ({
  ...saved,
  episode: latest.episode,
  scene: latest.scene,
  previous: latest.previous,
  next: latest.next,
  segment: latest.segment,
  neighbors: latest.neighbors,
});

/** 左边的列表里，这个镜头做到了哪一步。变了，中间和右边就要跟着重新读。 */
function useListedState(shotId: string): string {
  const { progress } = usePlace();
  const own = progress?.shots.find((shot) => shot.shotId === shotId);
  return own ? JSON.stringify(own) : '';
}

/**
 * 在这里选的、填的（choice）还算不算。报价里又不是它了，就是别处改掉的；之后再变回来，也不是在这里选的。
 */
function useStillMine<T extends object>(choice: T | null, isSame: boolean): boolean {
  const [replaced, setReplaced] = useState<T | null>(null);
  const isReplaced = choice !== null && !isSame;
  if (isReplaced && replaced !== choice) setReplaced(choice);
  return choice !== null && !isReplaced && replaced !== choice;
}

/** 变了才做，第一次不做：刚打开时读到的就是最新的。 */
function useOnChange(key: string, act: () => Promise<void>) {
  const before = useRef(key);
  useEffect(() => {
    if (before.current === key) return;
    before.current = key;
    void act();
  }, [key, act]);
}

/**
 * 镜头、任务和报价，一直保持最新：页面里任何地方写过之后（批量、改场、合成一段），左边的列表变了之后，
 * 回到这个页面时，以及任务还在进行时。模型列表只在没有读到时再读。
 */
function useProduction(loaded: ShotData, saves: Saves) {
  const shot = useLatest(loaded.shot, shotUrl(loaded.shot.id));
  const jobs = useLatest(loaded.jobs.data, jobsUrl(loaded.shot.id), loaded.jobs.failure);
  const preview = useLatest(
    loaded.preview.data,
    previewUrl(loaded.shot.segment.id),
    loaded.preview.failure,
  );
  const settings = useLatest(loaded.settings, settingsUrl(loaded.shot.work.id));
  const models = useLatest(loaded.models.data, MODELS_URL, loaded.models.failure);
  const { read: readShot, problem: shotProblem } = shot;
  const { read: readSettings, problem: settingsProblem } = settings;
  const { read: readLatestJobs } = jobs;
  const { read: readLatestPreview } = preview;
  const { read: readModels } = models;
  const hasModels = models.latest !== null;
  const all = jobs.latest?.jobs ?? [];
  // 保存后，有了新的配音，或者视频任务有了结果，报价和检查都会变。
  const takes = jobs.latest?.lines
    .map((line) => [line.take?.mediaId, line.takes[0]?.jobId].join())
    .join();
  const unfinished = all.filter((job) => ACTIVE_STATUSES.includes(job.status)).length;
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
  /** 配音的报价是按第几次保存的内容算的。 */
  const [speechQuote, setSpeechQuote] = useState(saves.count);
  const readJobs = useCallback(async () => {
    const { count } = now.current;
    const isRead = await readLatestJobs();
    if (isRead) setSpeechQuote((before) => Math.max(before, count));
    return isRead;
  }, [readLatestJobs]);
  const refreshJobs = useCallback(async () => {
    await readJobs();
  }, [readJobs]);
  const requote = useCallback(async () => {
    await readPreview();
  }, [readPreview]);
  useOnChange(String(saves.count), refreshJobs);
  useOnChange([saves.count, takes, unfinished].join(), requote);
  const activity = useActivity(all);
  usePolling(activity, refreshJobs);
  const durationMs = preview.latest?.shots.find(({ id }) => id === loaded.shot.id)?.durationMs;
  const hasPick = useStillMine(
    quote.pick,
    !preview.latest || quote.pick?.videoModel === preview.latest.videoModel,
  );
  const hasFilled = useStillMine(
    quote.filled,
    !preview.latest || quote.filled?.durationMs === durationMs,
  );

  const read = useCallback(async () => {
    const results = await Promise.all([readJobs(), readPreview()]);
    return results.every(Boolean);
  }, [readJobs, readPreview]);
  const missesSettings = settingsProblem !== '';
  const readAll = useCallback(async () => {
    const [isRead, isShotRead] = await Promise.all([
      read(),
      readShot(),
      hasModels || readModels(),
      missesSettings && readSettings(),
    ]);
    return isRead && isShotRead;
  }, [read, readShot, hasModels, readModels, missesSettings, readSettings]);
  const refresh = useCallback(async () => {
    await readAll();
  }, [readAll]);
  // 镜头是最先读的，比它晚变的都要补读。
  const from = { loaded: loaded.shot };
  const place = [loaded.shot.work.id, loaded.shot.episode.id] as const;
  useKeepFresh(
    readAll,
    changesInEpisode(...place, 'works', 'episodes', 'shots', 'settings', 'choices', 'models'),
    { ...from, afterWrites: true },
  );
  // 角色只在设定那边改，在这里写过之后不用读。
  useKeepFresh(readSettings, changesInWork(place[0], 'settings'), from);
  useKeepFresh(readModels, changesOf('models'), { ...from, onlyChanges: true });
  // 同一集里别的镜头做完了也会说一声，所以只在这个镜头有任务时读；没有的，由左边的列表变了来定。
  const isWaiting = activity !== null;
  useKeepFresh(readJobs, (change) => isWaiting && changesInEpisode(...place, 'jobs')(change), {
    ...from,
    onlyChanges: true,
  });
  // 别的窗口新建了角色，又加进了这个镜头。
  const strangers = strangersIn(shot.latest, settings.latest);
  useEffect(() => {
    if (strangers) void readSettings();
  }, [strangers, readSettings]);
  const listed = useListedState(loaded.shot.id);
  const seen = useRef(listed);
  useEffect(() => {
    // 第一次读到时，和刚打开的这一份是同时的。
    const isFirst = seen.current === '';
    if (seen.current === listed) return;
    seen.current = listed;
    if (!isFirst) void refresh();
  }, [listed, refresh]);
  return {
    latest: shot.latest,
    characters: settings.latest.characters,
    jobs: jobs.latest,
    preview: preview.latest,
    models: models.latest,
    quoted: quote.count === saves.count ? quote.count : null,
    speechQuoted: speechQuote === saves.count ? speechQuote : null,
    own: {
      videoModel: hasPick ? (quote.pick?.videoModel ?? null) : null,
      durationMs: hasFilled ? (quote.filled?.durationMs ?? null) : null,
    },
    stale: jobs.problem || preview.problem || shotProblem || settingsProblem,
    failure: jobs.problem || preview.problem || models.problem,
    read,
    refresh,
  };
}

/** 镜头里提到、但还不认识的角色和造型。都认识时为空。 */
function strangersIn({ cast, lines }: Shot, { characters }: WorkSettings): string {
  const known = new Set(
    characters.flatMap(({ id, looks }) => [id, ...looks.map((look) => look.id)]),
  );
  const mentioned = [
    ...cast.flatMap(({ characterId, lookId }) => [characterId, lookId]),
    ...lines.map(({ characterId }) => characterId),
  ];
  return mentioned.filter((id) => !known.has(id)).join();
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
  const { hash, key } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: 又点了一次同一个地方时，也要再过去
  useEffect(() => {
    const id = decodeURIComponent(hash.slice(1));
    const panel = id && document.getElementById(id)?.closest<HTMLElement>('[data-tab]');
    if (panel) go({ tab: panel.dataset.tab as ShotTab, id });
  }, [hash, key, go]);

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
