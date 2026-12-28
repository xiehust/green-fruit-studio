import { ACTIVE_STATUSES, ATTENTION_STATUSES, type WorkJobs } from '@green-fruit/shared';
import { Link, useParams } from 'react-router';
import { BudgetSummary } from '../BudgetSummary.tsx';
import { JobCard } from '../JobCard.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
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
    <>
      <p>
        <Link to="/works">← 全部作品</Link>
      </p>
      <LoadedView state={state} reload={reload}>
        {(loaded) => <Jobs key={loaded.work.id} loaded={loaded} url={url} />}
      </LoadedView>
    </>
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
  return (
    <>
      <h1>{work.name}</h1>
      <WorkTabs workId={work.id} />
      <RefreshProblem problem={problem} refresh={refresh} />
      <section className="card wide block">
        <h2>预算</h2>
        <BudgetSummary budget={budget} workId={work.id} />
      </section>
      {waiting.length > 0 && (
        <section className="card wide block" aria-label="等你处理">
          <h2>等你处理（{waiting.length}）</h2>
          {waiting.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              workerRunning={workerRunning}
              showShot
              onChanged={refresh}
            />
          ))}
        </section>
      )}
      <section className="card wide block" aria-label="全部记录">
        <h2>生成记录</h2>
        {jobs.length === 0 && (
          <p className="muted">还没有生成过。在镜头页面生成配音和视频后，会显示在这里。</p>
        )}
        {rest.map((job) => (
          <JobCard
            key={job.id}
            job={job}
            workerRunning={workerRunning}
            showShot
            onChanged={refresh}
          />
        ))}
      </section>
    </>
  );
}
