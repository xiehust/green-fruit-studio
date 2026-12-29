import { ArrowRight, CircleCheck } from 'lucide-react';
import { ButtonLink } from '../ui/Button.tsx';
import { describeTodo, isTodo, nextShot, shotPath, useEpisodeShots } from './EpisodeShots.tsx';
import { useJobs, useShot } from './ShotProvider.tsx';

/**
 * 选用之后停在原地，由主人决定什么时候去下一个。和播放放在一行，画面再高、窗口再矮也看得到，
 * 而且换了镜头还在原来的地方，可以一直点下去。
 */
export function NextShot() {
  const { shot } = useShot();
  const jobs = useJobs();
  const { shots } = useEpisodeShots();
  const next = nextShot(shots, shot.id);
  if (!next) {
    return (
      jobs.selection && (
        <p className="next-shot done">
          <CircleCheck size={15} aria-hidden />
          这一集的镜头都选好了
        </p>
      )
    );
  }
  return (
    <ButtonLink to={shotPath(next)} size="small" icon={ArrowRight} className="icon-end next-shot">
      下一个{isTodo(next) ? '要处理的' : '还没做完的'}：镜头 {next.number}（{describeTodo(next)}）
    </ButtonLink>
  );
}

/** 用的是第几个候选。写在画面下面，选用的那个画面上也有标记。 */
export function ChosenCandidate() {
  const jobs = useJobs();
  const number = jobs.candidates.findIndex(({ jobId }) => jobId === jobs.selection?.jobId);
  if (number < 0) return null;
  return (
    <p className="chosen-candidate" aria-live="polite">
      <CircleCheck size={15} aria-hidden />
      用的是候选 {jobs.candidates.length - number}，随时可以换，别的候选都留着
    </p>
  );
}
