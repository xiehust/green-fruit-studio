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
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { api, onWrite } from '../api.ts';
import { JumpContext, moveTo } from '../jump.ts';
import { LoadedView, LoadFailure } from '../LoadedView.tsx';
import { type ShotForm, toShotChanges, toShotForm } from '../ShotFields.tsx';
import { usePlace } from '../shell/place.tsx';
import { useLatest } from '../useLatest.ts';
import { usePolling } from '../usePolling.ts';
import { useRefreshOnReturn } from '../useRefreshOnReturn.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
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

export const SHOT_TABS = ['content', 'generate', 'records'] as const;
export type ShotTab = (typeof SHOT_TABS)[number];

export interface BlockingForm {
  blocking: string;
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
  preview: SegmentPreview | null;
  models: VideoModelOption[] | null;
  /** 正在进行的视频任务，好了会多一个候选。 */
  running: readonly Job[];
  /** 上一次生成还等人处理。 */
  unsettled: Job | undefined;
  /** 没有读到最新的任务或报价时的原因。这时不能提交会花钱的请求。 */
  stale: string;
  /** 任务、报价或模型列表没有读到的原因。 */
  failure: string;
  /** 报价是按第几次保存的内容算的。为 null 时正在按刚保存的重新算。 */
  quoted: number | null;
  /** 重新读取任务和报价，返回有没有真的读到。 */
  read: () => Promise<boolean>;
  refresh: () => Promise<void>;
  /** 连镜头一起重新读取，表单也从头开始。 */
  reload: () => void;
  /** 换成最新的分法，写了还没保存的都留着，仍然没有保存。 */
  reloadWithDraft: () => void;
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
  const { state, latest, reload } = useShotData(shotId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const reloadWith = useCallback(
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
  // 换镜头时先留着上一个，读好了再一起换过来，不会闪一下空白。这时它不接受操作。
  const isLeaving = state.status === 'loading';
  const data = state.status === 'ready' ? state.data : isLeaving ? latest : null;
  if (data) {
    // 合成一段或拆开之后，站位和候选都换了，重新来过。
    const key = `${data.shot.id} ${data.shot.segment.id}`;
    return (
      <Ready
        key={key}
        {...props}
        loaded={data}
        draft={draft?.shotId === data.shot.id ? draft : null}
        isLeaving={isLeaving}
        reloadWith={reloadWith}
      />
    );
  }
  return (
    <LoadedView state={state} reload={reload}>
      {() => null}
    </LoadedView>
  );
}

function Ready({
  loaded,
  draft,
  isLeaving,
  reloadWith,
  tab,
  onTab,
  children,
}: Omit<Props, 'shotId'> & {
  loaded: ShotData;
  /** 正在换到另一个镜头。 */
  isLeaving: boolean;
  /** 只在刚换过来时用一次。 */
  draft: Draft | null;
  reloadWith: (draft: Draft | null) => void;
}) {
  /** 每次保存后加 1，重新检查。 */
  const [saves, setSaves] = useState(0);
  const save = async <T,>(url: string, body: object): Promise<T> => {
    try {
      return await api<T>('PATCH', url, { body });
    } finally {
      setSaves((count) => count + 1);
    }
  };
  const editor = useVersionedForm<Shot, ShotForm>({
    loaded: draft?.shot ?? loaded.shot,
    draft: draft?.form,
    toForm: toShotForm,
    toChanges: toShotChanges,
    send: (body) => save(`/api/shots/${loaded.shot.id}`, body),
  });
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

  const { read, refresh, stale, failure, quoted, jobs, preview, models, latest, characters } =
    useProduction(loaded, saves);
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
  const reload = useCallback(() => reloadWith(null), [reloadWith]);
  const reloadWithDraft = () =>
    reloadWith({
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
    running: videos.filter((job) => ACTIVE_STATUSES.includes(job.status)),
    unsettled: videos.find((job) => ATTENTION_STATUSES.includes(job.status)),
    stale: isOutdated ? '这个镜头的分法在别处改过了' : stale,
    failure,
    quoted,
    read,
    refresh,
    reload,
    reloadWithDraft,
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
function useProduction(loaded: ShotData, saves: number) {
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
  const { refresh: refreshJobs, read: readJobs } = jobs;
  const { refresh: refreshPreview, read: readPreview } = preview;
  const { read: readModels } = models;
  const hasModels = models.latest !== null;
  const all = jobs.latest?.jobs ?? [];
  // 保存后，有了新的配音，或者视频任务有了结果，报价和检查都会变。
  const takes = jobs.latest?.lines
    .map((line) => [line.take?.mediaId, line.takes[0]?.jobId].join())
    .join();
  const unfinished = all.filter((job) => ACTIVE_STATUSES.includes(job.status)).length;
  const [quoted, setQuoted] = useState(0);
  const requote = useCallback(async () => {
    await refreshPreview();
    setQuoted(saves);
  }, [refreshPreview, saves]);
  useOnChange([saves, takes, unfinished].join(), requote);
  usePolling(activityOf(all), refreshJobs);

  const read = useCallback(async () => {
    const results = await Promise.all([readJobs(), readPreview()]);
    return results.every(Boolean);
  }, [readJobs, readPreview]);
  const missesSettings = settingsProblem !== '';
  const refresh = useCallback(async () => {
    await Promise.all([
      read(),
      readShot(),
      hasModels || readModels(),
      missesSettings && readSettings(),
    ]);
  }, [read, readShot, hasModels, readModels, missesSettings, readSettings]);
  useEffect(() => onWrite(() => void refresh()), [refresh]);
  // 角色只在设定那边改，所以回到这个页面时才读。
  const refreshAll = useCallback(async () => {
    await Promise.all([refresh(), readSettings()]);
  }, [refresh, readSettings]);
  useRefreshOnReturn(refreshAll);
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
    quoted: quoted === saves ? quoted : null,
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
