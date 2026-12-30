import {
  readSource,
  type ScriptEpisode,
  type ScriptEpisodeSummary,
  type WorkScripts,
} from '@green-fruit/shared';
import {
  ChevronDown,
  ClipboardPaste,
  FileText,
  type LucideIcon,
  ScrollText,
  Upload,
} from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { AgentCanAdapt } from '../agent/AgentSetup.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { comparePath, scriptPath } from '../links.ts';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { useEnterScript } from '../shell/place.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Menu, MenuHeading, MenuLink } from '../ui/Menu.tsx';
import { Notice } from '../ui/Notice.tsx';
import { type Affects, changesInWork, plainJobsIn, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { BreakdownView } from './BreakdownView.tsx';
import { ImportDialog } from './ImportDialog.tsx';
import { LateImportProblem } from './LateImportProblem.tsx';
import { ScriptWorkspace } from './ScriptWorkspace.tsx';
import { SourcePane } from './SourcePane.tsx';
import { isSplitting, SplitState } from './SplitState.tsx';
import { NO_SELECTION } from './selection.ts';

/** 剧本：原文、拆好的场和镜头、要主人看的问题，最后做确认一。 */
export function ScriptPage() {
  const { id = '' } = useParams();
  const url = `/api/works/${encodeURIComponent(id)}/scripts`;
  const { state, reload } = useLoad<WorkScripts>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Scripts key={loaded.work.id} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

/** 不写是哪一集时：最近导入的那份里，第一个还没确认的。 */
function firstOpen({ scripts }: WorkScripts): string | null {
  const [latest] = scripts;
  const isConfirmed = ({ breakdowns, usedBy }: ScriptEpisodeSummary) =>
    usedBy !== null || breakdowns.some((draft) => draft.episodeId !== null);
  const open = latest?.episodes.find((episode) => !isConfirmed(episode)) ?? latest?.episodes[0];
  return open?.id ?? null;
}

/** 剧本、拆分稿和正在拆的任务。预算和用哪个模型也写在这一页。 */
const affectsScript = (workId: string): Affects => {
  const isContent = changesInWork(workId, 'scripts', 'episodes', 'works', 'models');
  const isJob = plainJobsIn(workId);
  return (change) => isContent(change) || isJob(change);
};

function Scripts({ loaded, url }: { loaded: WorkScripts; url: string }) {
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  const [params] = useSearchParams();
  const [importing, setImporting] = useState<'file' | 'paste' | null>(null);
  const { work, scripts } = latest;
  const episodes = scripts.flatMap((script) => script.episodes);
  const wanted = params.get('episode');
  // 没有写明时，打开之后就一直是这一集：别处又导入了一份、确认了这一集，都不能自己换走。
  const [opened, setOpened] = useState(() => firstOpen(latest));
  const episodeId = wanted ?? opened ?? firstOpen(latest);
  if (episodeId !== opened) setOpened(episodeId);
  useEnterScript(work.id, episodes.some(({ id }) => id === episodeId) ? episodeId : null);
  usePolling(episodes.some(isSplitting) ? 'busy' : null, refresh);
  useKeepFresh(read, affectsScript(work.id), { loaded });

  return (
    <>
      {episodeId ? (
        <EpisodeLoader
          key={episodeId}
          id={episodeId}
          scripts={latest}
          listProblem={problem}
          onListChanged={refresh}
          onImport={setImporting}
        />
      ) : (
        <Page title="剧本">
          <EmptyState
            icon={ScrollText}
            action={
              <Button variant="primary" icon={Upload} onClick={() => setImporting('file')}>
                导入剧本
              </Button>
            }
          >
            还没有剧本。导入一份写好的，自动拆成场和镜头；也可以不用剧本，直接在“分镜”里一集集建。
          </EmptyState>
          <AgentCanAdapt />
          <LateImportProblem />
        </Page>
      )}
      {/* 有了第一份剧本，上面就整个换掉，所以放在外面：正导入到一半的才不会没有。 */}
      <ImportDialog
        open={importing !== null}
        paste={importing === 'paste'}
        workId={work.id}
        onClose={() => {
          setImporting(null);
          void refresh();
        }}
        onImported={() => void refresh()}
      />
    </>
  );
}

interface EpisodeProps {
  scripts: WorkScripts;
  listProblem: string;
  onListChanged: () => Promise<void>;
  onImport: (way: 'file' | 'paste') => void;
}

function EpisodeLoader({ id, ...props }: EpisodeProps & { id: string }) {
  const url = `/api/script-episodes/${encodeURIComponent(id)}`;
  const { state, reload } = useLoad<ScriptEpisode>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(episode) => <EpisodeView loaded={episode} url={url} {...props} />}
    </LoadedView>
  );
}

function EpisodeView({
  loaded,
  url,
  scripts,
  listProblem,
  onListChanged,
  onImport,
}: EpisodeProps & { loaded: ScriptEpisode; url: string }) {
  const { latest: episode, read: readEpisode, problem } = useLatest(loaded, url);
  const [params, setParams] = useSearchParams();
  const read = useCallback(async () => {
    const [isRead] = await Promise.all([readEpisode(), onListChanged()]);
    return isRead;
  }, [readEpisode, onListChanged]);
  const refresh = useCallback(async () => {
    await read();
  }, [read]);
  const reader = { read, stale: problem !== '' };
  usePolling(isSplitting(episode) ? 'busy' : null, refresh);
  // 剧本的列表由外面读。
  useKeepFresh(readEpisode, affectsScript(episode.work.id), { loaded });

  const { breakdowns } = episode;
  const wanted = params.get('draft');
  // 重新拆完时，还停在原来那份上，不打断正在做的修改。
  const [first] = breakdowns;
  const [opened, setOpened] = useState(first?.id);
  if (first && !opened) setOpened(first.id);
  const draftId = [wanted, opened, first?.id].find((id) => breakdowns.some((one) => one.id === id));
  // 打开页面时还没有拆分稿，就是在这里看着它拆好的。
  const [startedEmpty] = useState(first === undefined);
  const header = (
    <SourceHeader
      episode={episode}
      scripts={scripts}
      onImport={onImport}
      onOpenList={() => void onListChanged()}
    />
  );
  const trouble = (
    <>
      <LateImportProblem />
      <RefreshProblem problem={problem || listProblem} refresh={refresh} />
    </>
  );

  if (draftId) {
    return (
      <BreakdownView
        key={draftId}
        id={draftId}
        episode={episode}
        budget={scripts.budget}
        confirmedElsewhere={confirmedElsewhere(scripts, episode)}
        justSplit={startedEmpty}
        sourceHeader={header}
        trouble={trouble}
        reader={reader}
        onShowDraft={(id) => setParams({ episode: episode.id, draft: id })}
      />
    );
  }
  return (
    <SourceOnly episode={episode} header={header}>
      {trouble}
      {episode.usedBy ? (
        <InUse episode={episode} episodeId={episode.usedBy} />
      ) : (
        <>
          <SplitState episode={episode} reader={reader} />
          <UpdateOffer scripts={scripts} episode={episode} />
        </>
      )}
    </SourceOnly>
  );
}

/**
 * 这部作品的另一份剧本里，已经确认过的同一集。标题一样就是同一集；有一边没有标题时，看是第几集。
 * 每集一个文件分开导入的，都是第 1 集，靠标题分开。
 */
function confirmedElsewhere(scripts: WorkScripts, episode: ScriptEpisode): string {
  const same = findSame(scripts, episode, (one) =>
    one.breakdowns.some((draft) => draft.episodeId !== null),
  );
  return same ? nameOf(same) : '';
}
const nameOf = ({ order, title }: ScriptEpisodeSummary) => `第 ${order} 集${title && `“${title}”`}`;
const findSame = (
  { scripts }: WorkScripts,
  { id, order, title }: ScriptEpisode,
  isDone: (one: ScriptEpisodeSummary) => boolean,
) =>
  scripts
    .flatMap((script) => script.episodes)
    .find(
      (one) =>
        one.id !== id &&
        isDone(one) &&
        (one.title && title ? one.title === title : one.order === order),
    );

/** 换剧本时导入的，镜头已经对应到它，不用再拆。 */
function InUse({ episode, episodeId }: { episode: ScriptEpisode; episodeId: string }) {
  return (
    <div className="script-start">
      <h1>已经用它换过剧本</h1>
      <p>镜头现在对应的就是这份剧本，不用再拆。</p>
      <div className="actions">
        <ButtonLink variant="primary" size="large" to={`/episodes/${episodeId}`}>
          去看镜头
        </ButtonLink>
        <ButtonLink size="large" to={comparePath(episode.work.id, episodeId)}>
          看换了什么
        </ButtonLink>
      </div>
    </div>
  );
}

/** 同一集已经确认过：多半是剧本改了再导入的，可以更新原来的，不用再建一集。 */
function UpdateOffer({ scripts, episode }: { scripts: WorkScripts; episode: ScriptEpisode }) {
  const same = findSame(scripts, episode, (one) => one.usedBy !== null);
  if (!same?.usedBy || isSplitting(episode)) return null;
  return (
    <div className="script-start">
      <Notice tone="info">
        <p>
          {nameOf(same)}
          已经确认过。如果这是改过的剧本，可以和原来的逐处对照，只改要改的镜头，不用重新拆。
        </p>
        <div className="actions">
          <ButtonLink size="small" to={comparePath(episode.work.id, same.usedBy, episode.id)}>
            和原来的对照
          </ButtonLink>
        </div>
      </Notice>
    </div>
  );
}

/** 还没有拆分稿：左边先看原文，中间写现在能做什么。 */
function SourceOnly({
  episode,
  header,
  children,
}: {
  episode: ScriptEpisode;
  header: ReactNode;
  children: ReactNode;
}) {
  const source = useMemo(() => readSource(episode.paragraphs), [episode.paragraphs]);
  return (
    <ScriptWorkspace
      title={`剧本 · 第 ${episode.order} 集`}
      side={
        <section className="side script-side" aria-label="原文">
          {header}
          <div className="script-scroll" data-pane>
            <SourcePane
              source={source}
              content={null}
              issues={[]}
              selection={NO_SELECTION}
              readOnly
              onSelect={() => {}}
              onRun={() => {}}
              onMarkLine={() => {}}
            />
          </div>
        </section>
      }
    >
      <div className="script-scroll">{children}</div>
    </ScriptWorkspace>
  );
}

/** 左边的标题：现在看的是哪份剧本的哪一集，点开换一集；右边导入新的。 */
function SourceHeader({
  episode,
  scripts,
  onImport,
  onOpenList,
}: {
  episode: ScriptEpisode;
  scripts: WorkScripts;
  onImport: (way: 'file' | 'paste') => void;
  /** 改过之后，各集还剩几个问题会变，打开列表时重新读。 */
  onOpenList: () => void;
}) {
  const { script, work } = episode;
  const name = `第 ${episode.order} 集${episode.title && ` ${episode.title}`}`;
  const isOnly = scripts.scripts.length === 1 && scripts.scripts[0]?.episodes.length === 1;
  const label = (
    <>
      <FileText size={16} className="script-file-icon" aria-hidden />
      <span className="script-file-name">
        <strong>{name}</strong>
        <span className="muted">
          {episode.characters.toLocaleString()} 字{script.name && ` · ${script.name}`}
        </span>
      </span>
    </>
  );
  return (
    <header className="script-pane-header">
      {isOnly ? (
        <div className="script-file">{label}</div>
      ) : (
        <Menu
          onOpen={onOpenList}
          trigger={
            <button type="button" className="script-file">
              {label}
              <ChevronDown size={14} aria-hidden />
              <span className="visually-hidden">换一集剧本</span>
            </button>
          }
        >
          {scripts.scripts.map((one) => (
            <div key={one.id}>
              <MenuHeading>
                {one.name || '粘贴的剧本'}，{new Date(one.createdAt).toLocaleString('zh-CN')} 导入
              </MenuHeading>
              {one.episodes.map((item) => (
                <MenuLink
                  key={item.id}
                  to={scriptPath(work.id, item.id)}
                  current={item.id === episode.id}
                  note={stateOf(item)}
                >
                  第 {item.order} 集{item.title && ` · ${item.title}`}
                </MenuLink>
              ))}
            </div>
          ))}
        </Menu>
      )}
      <div className="script-header-actions">
        <HeaderButton icon={ClipboardPaste} onClick={() => onImport('paste')}>
          粘贴
        </HeaderButton>
        <HeaderButton icon={Upload} onClick={() => onImport('file')}>
          换文件
        </HeaderButton>
      </div>
    </header>
  );
}

const HeaderButton = ({
  icon,
  onClick,
  children,
}: {
  icon: LucideIcon;
  onClick: () => void;
  children: string;
}) => (
  <Button size="small" variant="quiet" icon={icon} onClick={onClick} className="outlined">
    {children}
  </Button>
);

function stateOf(episode: WorkScripts['scripts'][number]['episodes'][number]): string {
  if (episode.usedBy) return '已确认';
  if (episode.breakdowns.some((draft) => draft.episodeId !== null)) return '换成别的了';
  if (isSplitting(episode)) return '正在拆';
  const [draft] = episode.breakdowns;
  if (draft) return draft.blocking > 0 ? `${draft.blocking} 处要处理` : '等你确认';
  return episode.job?.status === 'failed' ? '没有拆成' : '还没拆';
}
