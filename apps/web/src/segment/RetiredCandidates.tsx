import type { RetiredCandidate, Segment } from '@green-fruit/shared';
import { shotsLabel } from '../batch/words.ts';
import { MediaPlayer } from '../MediaPlayer.tsx';
import { formatPrice } from '../money.ts';
import { Badge } from '../ui/Badge.tsx';
import { classes } from '../ui/classes.ts';

/** 合成一段或拆开之前的候选：一直留着，写明为什么现在不能选用，怎样才能再选。 */
export function RetiredCandidates({
  candidates,
  segment,
}: {
  candidates: RetiredCandidate[];
  /** 现在的段。 */
  segment: Pick<Segment, 'shots'>;
}) {
  if (candidates.length === 0) return null;
  return (
    <details className="fold retired">
      <summary>改分法之前的 {candidates.length} 个候选（现在不能选用）</summary>
      <div className={classes('candidates', candidates[0]?.aspectRatio === '16:9' && 'landscape')}>
        {candidates.map((candidate) => (
          <article
            key={candidate.jobId}
            className="candidate"
            aria-label={`${shotsLabel(candidate.shots)} 以前的候选`}
          >
            <MediaPlayer
              result={candidate.result}
              label={`${shotsLabel(candidate.shots)} 以前的候选的视频`}
              showDuration={false}
            />
            <header className="candidate-header">
              <strong>拍的是{shotsLabel(candidate.shots)}</strong>
              {candidate.selected && <Badge>以前选用的</Badge>}
            </header>
            <p>{whyNot(candidate, segment)}</p>
            <p className="muted">
              {candidate.modelLabel}，{new Date(candidate.createdAt).toLocaleString('zh-CN')}{' '}
              {candidate.isImported ? '导入，没有花费' : '生成，'}
              {candidate.free || candidate.isImported ? '' : '花费 '}
              {!candidate.isImported &&
                formatPrice(candidate.costCents, candidate.simulated, candidate.free)}
            </p>
          </article>
        ))}
      </div>
    </details>
  );
}

function whyNot({ shots }: RetiredCandidate, segment: Pick<Segment, 'shots'>): string {
  const gone = shots.filter(({ deleted }) => deleted);
  if (gone.length > 0) return `里面有${shotsLabel(gone)}，已经删掉了，所以不能再选用。`;
  const now =
    segment.shots.length > 1
      ? `${shotsLabel(segment.shots)} 合成一段`
      : `${shotsLabel(segment.shots)} 自己一段`;
  return `现在${now}，和它拍的不一样，所以不能选用。${shots.length === 1 ? '拆开' : '重新分成那样'}之后又能选。`;
}
