import { ACTIVE_STATUSES, ATTENTION_STATUSES, type Job, type WorkJobs } from '@green-fruit/shared';
import { ListChecks } from 'lucide-react';
import { useParams } from 'react-router';
import { BudgetSummary } from '../BudgetSummary.tsx';
import { JobCard } from '../JobCard.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Panel } from '../ui/Panel.tsx';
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
  const { latest, refresh, problem } = useLatest(loaded, url);
  const { work, budget, jobs, workerRunning } = latest;
  usePolling(
    jobs.some((job) => ACTIVE_STATUSES.includes(job.status)),
    refresh,
  );
  const waiting = jobs.filter((job) => ATTENTION_STATUSES.includes(job.status));
  const rest = jobs.filter((job) => !waiting.includes(job));
  const show = (job: Job) => (
    <JobCard key={job.id} job={job} workerRunning={workerRunning} showShot onChanged={refresh} />
  );
  return (
    <Page title={work.name}>
      <WorkTabs workId={work.id} />
      <RefreshProblem problem={problem} refresh={refresh} />
      <Panel title="预算">
        <BudgetSummary budget={budget} workId={work.id} />
      </Panel>
      {waiting.length > 0 && (
        <Panel title={`等你处理（${waiting.length}）`} aria-label="等你处理">
          {waiting.map(show)}
        </Panel>
      )}
      <Panel title="生成记录" aria-label="全部记录">
        {jobs.length === 0 && (
          <EmptyState icon={ListChecks}>
            还没有生成过。在镜头页面生成配音和视频后，会显示在这里。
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
