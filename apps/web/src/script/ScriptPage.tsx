import { readSource, type ScriptEpisode, type WorkScripts } from '@green-fruit/shared';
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
import { LoadedView } from '../LoadedView.tsx';
import { scriptPath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { useEnterScript } from '../shell/place.tsx';
import { Button } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Menu, MenuHeading, MenuLink } from '../ui/Menu.tsx';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { BreakdownView } from './BreakdownView.tsx';
import { ImportDialog } from './ImportDialog.tsx';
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
  const isConfirmed = ({ breakdowns }: { breakdowns: { episodeId: string | null }[] }) =>
    breakdowns.some((draft) => draft.episodeId !== null);
  const open = latest?.episodes.find((episode) => !isConfirmed(episode)) ?? latest?.episodes[0];
  return open?.id ?? null;
}

function Scripts({ loaded, url }: { loaded: WorkScripts; url: string }) {
  const { latest, refresh, problem } = useLatest(loaded, url);
  const [params] = useSearchParams();
  const [importing, setImporting] = useState<'file' | 'paste' | null>(null);
  /** 关掉对话框之后才知道没有导入成。 */
  const [importProblem, setImportProblem] = useState('');
  const startImport = (way: 'file' | 'paste') => {
    setImportProblem('');
    setImporting(way);
  };
  const { work, scripts } = latest;
  const episodes = scripts.flatMap((script) => script.episodes);
  const wanted = params.get('episode');
  const episodeId = wanted ?? firstOpen(latest);
  useEnterScript(work.id, episodes.some(({ id }) => id === episodeId) ? episodeId : null);
  usePolling(episodes.some(isSplitting), refresh);

  const dialog = (
    <ImportDialog
      open={importing !== null}
      paste={importing === 'paste'}
      workId={work.id}
      onClose={() => {
        setImporting(null);
        void refresh();
      }}
      onImported={(problem) => {
        setImportProblem(problem);
        void refresh();
      }}
    />
  );
  if (!episodeId) {
    return (
      <Page title="剧本">
        <EmptyState
          icon={ScrollText}
          action={
            <Button variant="primary" icon={Upload} onClick={() => startImport('file')}>
              导入剧本
            </Button>
          }
        >
          还没有剧本。导入一份写好的，自动拆成场和镜头；也可以不用剧本，直接在“分镜”里一集集建。
        </EmptyState>
        <Problem text={importProblem} />
        {dialog}
      </Page>
    );
  }
  return (
    <>
      <EpisodeLoader
        key={episodeId}
        id={episodeId}
        scripts={latest}
        listProblem={problem}
        importProblem={importProblem}
        onListChanged={refresh}
        onImport={startImport}
      />
      {dialog}
    </>
  );
}

interface EpisodeProps {
  scripts: WorkScripts;
  listProblem: string;
  importProblem: string;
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
  importProblem,
  onListChanged,
  onImport,
}: EpisodeProps & { loaded: ScriptEpisode; url: string }) {
  const { latest: episode, refresh: refreshEpisode, problem } = useLatest(loaded, url);
  const [params, setParams] = useSearchParams();
  const refresh = useCallback(async () => {
    await Promise.all([refreshEpisode(), onListChanged()]);
  }, [refreshEpisode, onListChanged]);
  usePolling(isSplitting(episode), refresh);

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
      <Problem text={importProblem} />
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
        onEpisodeChanged={refresh}
        onShowDraft={(id) => setParams({ episode: episode.id, draft: id })}
      />
    );
  }
  return (
    <SourceOnly episode={episode} header={header}>
      {trouble}
      <SplitState episode={episode} onChanged={refresh} />
    </SourceOnly>
  );
}

/**
 * 这部作品的另一份剧本里，已经确认过的同一集。标题一样就是同一集；有一边没有标题时，看是第几集。
 * 每集一个文件分开导入的，都是第 1 集，靠标题分开。
 */
function confirmedElsewhere({ scripts }: WorkScripts, { id, order, title }: ScriptEpisode): string {
  const same = scripts
    .flatMap((script) => script.episodes)
    .find(
      (one) =>
        one.id !== id &&
        one.breakdowns.some((draft) => draft.episodeId !== null) &&
        (one.title && title ? one.title === title : one.order === order),
    );
  return same ? `第 ${same.order} 集${same.title && `“${same.title}”`}` : '';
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
  if (episode.breakdowns.some((draft) => draft.episodeId !== null)) return '已确认';
  if (isSplitting(episode)) return '正在拆';
  const [draft] = episode.breakdowns;
  if (draft) return draft.blocking > 0 ? `${draft.blocking} 处要处理` : '等你确认';
  return episode.job?.status === 'failed' ? '没有拆成' : '还没拆';
}
