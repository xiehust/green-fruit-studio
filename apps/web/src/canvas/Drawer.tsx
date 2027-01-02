import { activityOf, type EpisodeJobs, type EpisodeProgress } from '@green-fruit/shared';
import { ChevronDown, ChevronUp, ListChecks } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { JobCard } from '../JobCard.tsx';
import { EpisodePreview } from '../preview/EpisodePreview.tsx';
import { useBackground } from '../shell/background.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { usePlace } from '../shell/place.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { changesInEpisode } from '../useKeepFresh.ts';
import { useRemembered } from '../useRemembered.ts';
import { countActive } from './state.ts';

type DrawerTab = 'preview' | 'tasks';

/** 窗口比这还矮时，画布本来就不高，一开始先收起。 */
const TALL_ENOUGH = 860;

/** 画布下面的抽屉：整集预演，和这一集的任务。收起时两样都不读。 */
export function Drawer({
  episodeId,
  progress,
  currentShotId,
  onShotChange,
}: {
  episodeId: string;
  progress: EpisodeProgress;
  currentShotId: string | null;
  onShotChange: (shotId: string) => void;
}) {
  const [isOpen, setOpen] = useRemembered('canvas-drawer', window.innerHeight >= TALL_ENOUGH);
  const [tab, setTab] = useState<DrawerTab>('preview');
  const isMv = usePlace().summary?.work.kind === 'mv';
  const waiting = progress.shots.filter(({ attentionJobId }) => attentionJobId).length;
  const { going, idle } = countActive(progress.shots);
  const show = (next: DrawerTab) => {
    setTab(next);
    setOpen(true);
  };
  const tabOf = (value: DrawerTab, label: string, note?: ReactNode) => (
    <button
      type="button"
      className={classes('tab', isOpen && tab === value && 'active')}
      aria-pressed={isOpen && tab === value}
      onClick={() => show(value)}
    >
      {label}
      {note}
    </button>
  );
  const tabs = (
    // biome-ignore lint/a11y/useSemanticElements: 只是把两个按钮归在一起，不是表单
    <div className="tabs canvas-drawer-tabs" role="group" aria-label="下面显示什么">
      {tabOf('preview', isMv ? '整支预演' : '整集预演')}
      {tabOf(
        'tasks',
        '任务',
        <>
          {going > 0 && <Badge tone="run">{going} 个镜头在做</Badge>}
          {idle.map((text) => (
            <Badge key={text} tone="warn">
              {text}
            </Badge>
          ))}
          {waiting > 0 && <Badge tone="warn">{waiting} 个镜头等你处理</Badge>}
        </>,
      )}
    </div>
  );
  if (isOpen && tab === 'preview') {
    return (
      <div className="canvas-drawer">
        <PageBoundary resetKey={episodeId}>
          <EpisodePreview
            episodeId={episodeId}
            currentShotId={currentShotId}
            onShotChange={onShotChange}
            variant="drawer"
            heading={tabs}
            onCollapse={() => setOpen(false)}
          />
        </PageBoundary>
      </div>
    );
  }
  return (
    <section className="canvas-drawer" aria-label="任务">
      <header className="canvas-drawer-header">
        {tabs}
        <Button
          unlocked
          variant="quiet"
          size="small"
          icon={isOpen ? ChevronDown : ChevronUp}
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
    changesInEpisode(workId, episodeId, 'jobs', 'shots'),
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
