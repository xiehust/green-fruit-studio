import { ArrowRight, CircleCheck } from 'lucide-react';
import { ButtonLink } from '../ui/Button.tsx';
import { describeTodo, isTodo, nextShot, shotPath, useEpisodeShots } from './EpisodeShots.tsx';
import { useJobs, useShot } from './ShotProvider.tsx';

/** 选用之后停在原地，由主人决定什么时候去下一个。 */
export function NextShot() {
  const { shot } = useShot();
  const jobs = useJobs();
  const { shots } = useEpisodeShots();
  const next = nextShot(shots, shot.id);
  const number = jobs.candidates.findIndex(({ jobId }) => jobId === jobs.selection?.jobId);
  const isDone = number >= 0;
  if (!isDone && !next) return null;
  return (
    <div className={isDone ? 'next-shot done' : 'next-shot'}>
      {isDone && (
        <p aria-live="polite">
          <CircleCheck size={15} aria-hidden />
          用的是候选 {jobs.candidates.length - number}，随时可以换，别的候选都留着
          {!next && '。这一集的镜头都选好了'}
        </p>
      )}
      {next && (
        <ButtonLink to={shotPath(next)} size="small" icon={ArrowRight} className="icon-end">
          下一个{isTodo(next) ? '要处理的' : '还没做完的'}：镜头 {next.number}（{describeTodo(next)}
          ）
        </ButtonLink>
      )}
    </div>
  );
}
