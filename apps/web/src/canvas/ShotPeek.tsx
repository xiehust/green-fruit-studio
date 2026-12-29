import type { EpisodeCanvas, ShotProgress } from '@green-fruit/shared';
import { ArrowRight } from 'lucide-react';
import { APPROVAL_LOOKS } from '../ApprovalBadge.tsx';
import { Picture } from '../MediaPlayer.tsx';
import { lookOfShot } from '../stages.ts';
import { Badge } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { referenceKey } from './layout.ts';
import { coverOf, type Selection, type Target, usedBy } from './state.ts';

/** 选中一个镜头时右边的内容：写了什么、用了哪些定稿、做到哪里。要改就打开镜头页。 */
export function ShotPeek({
  canvas,
  selection: { shot, scene },
  progress,
  onSelect,
}: {
  canvas: EpisodeCanvas;
  selection: Extract<Selection, { kind: 'shot' }>;
  progress: ShotProgress | undefined;
  onSelect: (target: Target) => void;
}) {
  const keys = usedBy(shot, scene);
  const references = canvas.references.filter((one) => keys.includes(referenceKey(one)));
  const look = progress && lookOfShot(progress);
  const job = progress?.attentionJobId ?? progress?.failure?.jobId;
  return (
    <>
      <section className="inspector-section" aria-label="进展">
        {progress && look && (
          <>
            <div className="badges">
              <Badge tone={look.tone} icon={look.icon}>
                {look.text}
              </Badge>
              {progress.active && progress.candidates > 0 && (
                <span className="muted">已经有 {progress.candidates} 个候选</span>
              )}
            </div>
            {progress.failure && !progress.active && <p>{progress.failure.problem}</p>}
            {progress.reasons.map((reason) => (
              <p key={reason} className="muted">
                {reason}
              </p>
            ))}
          </>
        )}
        <div className="actions">
          <ButtonLink
            to={`/shots/${shot.id}`}
            variant="primary"
            icon={ArrowRight}
            className="icon-end"
          >
            打开镜头 {shot.number}
          </ButtonLink>
          {job && <ButtonLink to={`/shots/${shot.id}#job-${job}`}>去看这个任务</ButtonLink>}
        </div>
      </section>
      <section className="inspector-section" aria-label="画面">
        <h3>画面</h3>
        <p className="canvas-action">
          {shot.action || <span className="muted">还没有填写动作</span>}
        </p>
        <p className="muted">
          {shot.lineCount > 0 ? `${shot.lineCount} 句台词` : '没有台词'}
          {progress && progress.speech.lines > 0 && `，${progress.speech.ready} 句有能用的配音`}
        </p>
      </section>
      <section className="inspector-section" aria-label="自动带上的定稿">
        <h3>自动带上的定稿</h3>
        {references.map((reference) => (
          <button
            type="button"
            key={referenceKey(reference)}
            className="canvas-used"
            onClick={() => onSelect({ kind: reference.kind, id: reference.id })}
          >
            <Picture id={coverOf(reference)} width={160} className="thumb" />
            <span>
              {reference.name}
              <span className="muted">
                {reference.approvedNumber === null
                  ? APPROVAL_LOOKS.none.label
                  : `第 ${reference.approvedNumber} 版`}
              </span>
            </span>
          </button>
        ))}
      </section>
    </>
  );
}
