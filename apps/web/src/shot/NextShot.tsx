import { ArrowRight, CircleCheck, History } from 'lucide-react';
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
    const chosen = jobs.candidates.find(({ jobId }) => jobId === jobs.selection?.jobId);
    if (!chosen) return null;
    // 用刚读到的，不用列表里的进度：那边晚一点才知道刚选用了。
    if (chosen.expired) {
      return (
        <p className="next-shot unfinished">
          <History size={15} aria-hidden />
          别的都处理完了，这一个可能过期，还要看一下
        </p>
      );
    }
    // 合成一段的一起选，和这一个一样。
    const others = shots.filter(
      ({ segmentId, progress }) => segmentId !== shot.segment.id && progress,
    );
    if (others.some(({ progress }) => progress?.stage !== 'selected')) {
      return <p className="next-shot muted">别的镜头还在做，做好了再选用</p>;
    }
    return (
      <p className="next-shot done">
        <CircleCheck size={15} aria-hidden />
        这一集的镜头都选好了
      </p>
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
