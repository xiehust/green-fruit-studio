import type { EpisodeRescripts, Rescript, WorkScripts } from '@green-fruit/shared';
import { FileUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { LoadedView } from '../LoadedView.tsx';
import { canvasPath, comparePath, type RescriptState, scriptPath } from '../links.ts';
import { ImportDialog } from '../script/ImportDialog.tsx';
import { Page } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Panel } from '../ui/Panel.tsx';
import { changesInEpisode, changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { Compare } from './Compare.tsx';
import { Records } from './Records.tsx';
import { scriptName } from './words.ts';
import './rescript.css';

/** 换剧本：选好了新的就逐处对照，没有选时看以前换过的。 */
export function RescriptPage() {
  const { id: workId = '' } = useParams();
  const [params] = useSearchParams();
  const episodeId = params.get('of') ?? '';
  const to = params.get('to');
  useEnterWork(workId, episodeId || undefined);
  const url = `/api/works/${encodeURIComponent(workId)}/scripts`;
  const { state, reload } = useLoad<WorkScripts>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Scripts key={loaded.work.id} {...{ loaded, url, episodeId, to }} />}
    </LoadedView>
  );
}

/** 换好、撤销、导入之后，哪一份正在用会变，所以写过之后重新读取，在别处改了也一样。 */
function Scripts({
  loaded,
  url,
  episodeId,
  to,
}: {
  loaded: WorkScripts;
  url: string;
  episodeId: string;
  to: string | null;
}) {
  const { latest: scripts, read } = useLatest(loaded, url);
  useKeepFresh(read, changesInWork(loaded.work.id, 'scripts', 'episodes'), {
    loaded,
    afterWrites: true,
  });
  return to ? (
    <Comparison key={`${episodeId}:${to}`} episodeId={episodeId} to={to} scripts={scripts} />
  ) : (
    <History key={episodeId} episodeId={episodeId} scripts={scripts} />
  );
}

function Comparison({
  episodeId,
  to,
  scripts,
}: {
  episodeId: string;
  to: string;
  scripts: WorkScripts;
}) {
  const url = `/api/episodes/${encodeURIComponent(episodeId)}/rescript?scriptEpisodeId=${encodeURIComponent(to)}`;
  const { state, reload } = useLoad<Rescript>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) =>
        loaded.old.id === loaded.next.id ? (
          <InUse rescript={loaded} />
        ) : (
          <Compare loaded={loaded} url={url} scripts={scripts} />
        )
      }
    </LoadedView>
  );
}

/** 这一份就是现在用的，没有可以对照的。 */
function InUse({ rescript: { work, episode, next } }: { rescript: Rescript }) {
  return (
    <Page title={`换剧本 · ${episode.label}`}>
      <p>这一集现在用的就是这份剧本，没有不同。</p>
      <div className="actions">
        <ButtonLink to={scriptPath(work.id, next.id)}>看这份剧本</ButtonLink>
        <ButtonLink to={comparePath(work.id, episode.id)}>看以前换过的</ButtonLink>
      </div>
    </Page>
  );
}

function History({ episodeId, scripts }: { episodeId: string; scripts: WorkScripts }) {
  const url = `/api/episodes/${encodeURIComponent(episodeId)}/rescripts`;
  const { state, reload } = useLoad<EpisodeRescripts>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <HistoryView loaded={loaded} url={url} scripts={scripts} />}
    </LoadedView>
  );
}

function HistoryView({
  loaded,
  url,
  scripts: { work, scripts },
}: {
  loaded: EpisodeRescripts;
  url: string;
  scripts: WorkScripts;
}) {
  const { latest, read, refresh } = useLatest(loaded, url);
  useKeepFresh(read, changesInEpisode(work.id, latest.episode.id, 'episodes', 'scripts', 'shots'), {
    loaded,
  });
  const { episode, records } = latest;
  /** 从别处点“换剧本”过来的，直接打开；以前换过的，先看得到记录。只在来的那一次，刷新和后退不算。 */
  const { state } = useLocation() as { state: RescriptState | null };
  const [importing, setImporting] = useState(
    state?.isImporting === true && loaded.records.length === 0,
  );
  const navigate = useNavigate();
  useEffect(() => {
    if (state?.isImporting) void navigate(comparePath(work.id, episode.id), { replace: true });
  }, [state, navigate, work.id, episode.id]);
  const others = scripts.flatMap((script) =>
    script.episodes
      .filter((one) => one.usedBy !== episode.id)
      .map((one) => ({
        id: one.id,
        name: `${scriptName({ name: script.name, order: one.order })}${one.title && ` ${one.title}`}，${new Date(script.createdAt).toLocaleString('zh-CN')} 导入`,
      })),
  );
  return (
    <Page
      title={`换剧本 · ${episode.label}`}
      back={<Link to={canvasPath(episode.id)}>← 这一集的画布</Link>}
      actions={
        <Button variant="primary" icon={FileUp} onClick={() => setImporting(true)}>
          {records.length > 0 ? '再换一次' : '换剧本'}
        </Button>
      }
    >
      {records.length === 0 ? (
        <EmptyState icon={FileUp}>
          还没有换过。导入改好的剧本，会和现在的逐处对照，由你决定哪些镜头要改。
        </EmptyState>
      ) : (
        <Records workId={work.id} records={records} onChanged={refresh} />
      )}
      {others.length > 0 && (
        <Panel title="已经导入的剧本" note="不用再导入，直接对照">
          <ul className="rescript-others">
            {others.map(({ id, name }) => (
              <li key={id}>
                <Link to={comparePath(work.id, episode.id, id)}>{name}</Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <ImportDialog
        open={importing}
        workId={work.id}
        replaces={episode}
        onClose={() => setImporting(false)}
        onImported={() => {}}
      />
    </Page>
  );
}
