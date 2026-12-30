import { type Job, needsPerson, type WorkJobs } from '@green-fruit/shared';
import { ListChecks } from 'lucide-react';
import { useParams } from 'react-router';
import { BudgetSummary } from '../BudgetSummary.tsx';
import { HeldJobsPanel } from '../generate/HeldJobsPanel.tsx';
import { JobCard } from '../JobCard.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useActivity } from '../useActivity.ts';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { WorkTabs } from '../WorkTabs.tsx';

/** 一部作品的预算和全部生成记录，包括已经删除的镜头的。 */
export function WorkJobsPage() {
  const { id = '' } = useParams();
  const url = `/api/works/${encodeURIComponent(id)}/jobs`;
  const { state, reload } = useLoad<WorkJobs>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Jobs key={loaded.work.id} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

function Jobs({ loaded, url }: { loaded: WorkJobs; url: string }) {
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  const { work, budget, jobs, held, workerRunning } = latest;
  usePolling(useActivity(jobs), refresh);
  // 去供应商那里充值、在别的窗口改过再回来，马上看到最新的。
  useKeepFresh(read, changesInWork(work.id, 'works', 'jobs', 'shots'), { loaded });
  // 余额不足停下的在上面一起处理，不用一个一个来。
  const heldIds = new Set(held?.jobs.map((job) => job.id));
  const waiting = jobs.filter((job) => needsPerson(job) && !heldIds.has(job.id));
  const rest = jobs.filter((job) => !waiting.includes(job));
  const show = (job: Job) => (
    <JobCard key={job.id} job={job} workerRunning={workerRunning} showShot onChanged={refresh} />
  );
  return (
    <Page title={work.name}>
      <WorkTabs workId={work.id} />
      <RefreshProblem problem={problem} refresh={refresh} />
      <Panel title="预算">
        <BudgetSummary budget={budget} workId={work.id} onSaved={refresh} />
      </Panel>
      <HeldJobsPanel workId={work.id} held={held} onChanged={refresh} />
      {waiting.length > 0 && (
        <Panel title={`等你处理（${waiting.length}）`} aria-label="等你处理">
          {waiting.map(show)}
        </Panel>
      )}
      <Panel title="生成记录" aria-label="全部记录">
        {jobs.length === 0 && (
          <EmptyState icon={ListChecks}>
            还没有生成过。在造型和地点的页面出图，在镜头页面生成配音和视频后，会显示在这里。
          </EmptyState>
        )}
        {jobs.length > 0 && rest.length === 0 && (
          <p className="muted">其余的都在上面，等你处理。</p>
        )}
        {rest.map(show)}
      </Panel>
    </Page>
  );
}
