import { activityOf, type EpisodeJobs, type EpisodeProgress } from '@green-fruit/shared';
import { ChevronDown, ChevronUp, ListChecks } from 'lucide-react';
import { Link } from 'react-router';
import { JobCard } from '../JobCard.tsx';
import { useBackground } from '../shell/background.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { usePlace } from '../shell/place.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { useRemembered } from './useRemembered.ts';

/** 画布下面的抽屉：这一集正在进行的、和等人处理的任务。收起时只写有几个镜头，不读任务。 */
export function TaskDrawer({
  episodeId,
  progress,
}: {
  episodeId: string;
  progress: EpisodeProgress;
}) {
  const [isOpen, setOpen] = useRemembered('canvas-drawer', false);
  const waiting = progress.shots.filter(({ attentionJobId }) => attentionJobId).length;
  const active = progress.shots.filter((shot) => shot.active && shot.active !== 'paused').length;
  return (
    <section className="canvas-drawer" aria-label="任务">
      <header className="canvas-drawer-header">
        <h2>任务</h2>
        {active > 0 && <Badge tone="run">{active} 个镜头在做</Badge>}
        {waiting > 0 && <Badge tone="warn">{waiting} 个镜头等你处理</Badge>}
        {active + waiting === 0 && <span className="muted">现在没有任务</span>}
        <Button
          variant="quiet"
          size="small"
          icon={isOpen ? ChevronDown : ChevronUp}
          aria-expanded={isOpen}
          onClick={() => setOpen(!isOpen)}
        >
          {isOpen ? '收起' : '展开'}
        </Button>
      </header>
      {isOpen && <Tasks episodeId={episodeId} />}
    </section>
  );
}

function Tasks({ episodeId }: { episodeId: string }) {
  const { workId } = usePlace();
  const { data, failed, retry } = useBackground<EpisodeJobs>(
    `/api/episodes/${episodeId}/jobs`,
    ({ jobs }) => activityOf(jobs),
  );
  return (
    <div className="canvas-drawer-body" tabIndex={-1}>
      {failed && <NotLoaded what={data ? '最新的任务' : '任务'} onRetry={retry} />}
      {data?.jobs.length === 0 && (
        <EmptyState icon={ListChecks}>
          没有正在进行、或者等你处理的任务。
          {workId && <Link to={`/works/${workId}/jobs`}>看全部生成记录</Link>}
        </EmptyState>
      )}
      {data?.jobs.map((job) => (
        <JobCard
          key={job.id}
          job={job}
          workerRunning={data.workerRunning}
          showShot
          onChanged={async () => retry()}
        />
      ))}
    </div>
  );
}
