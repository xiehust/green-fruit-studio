import {
  type CanvasReference,
  type EpisodeCanvas,
  IMAGE_PURPOSE_LABELS,
  REFERENCE_KIND_LABELS,
} from '@green-fruit/shared';
import { ArrowRight } from 'lucide-react';
import { APPROVAL_LOOKS } from '../ApprovalBadge.tsx';
import { Picture } from '../MediaPlayer.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { shotsUsing, type Target } from './state.ts';

/** 选中一份定稿时右边的内容：是哪一版，用在哪几个镜头，去哪里改。 */
export function ReferencePeek({
  canvas,
  reference,
  onSelect,
}: {
  canvas: EpisodeCanvas;
  reference: CanvasReference;
  onSelect: (target: Target) => void;
}) {
  const { kind, id, name, status, approvedNumber, images, voice } = reference;
  const { label, tone, icon } = APPROVAL_LOOKS[status];
  const shots = shotsUsing(canvas, reference);
  const what = REFERENCE_KIND_LABELS[kind];
  return (
    <>
      <section className="inspector-section" aria-label={what}>
        <div className="badges">
          <Badge tone={tone} icon={icon}>
            {label}
          </Badge>
          {approvedNumber !== null && (
            <span className="muted">镜头用的是第 {approvedNumber} 版</span>
          )}
        </div>
        <ul className="canvas-pictures">
          {images.map((image) => (
            <li key={image.id}>
              <Picture id={image.id} width={320} />
              <span className="muted">{IMAGE_PURPOSE_LABELS[image.purpose]}</span>
            </li>
          ))}
        </ul>
        {images.length === 0 && <p className="muted">还没有参考图。</p>}
        {kind === 'look' && (
          <p>
            <span className="muted">音色：</span>
            {voice ?? '还没有选'}
          </p>
        )}
        <ButtonLink
          to={kind === 'look' ? `/looks/${id}` : `/locations/${id}`}
          icon={ArrowRight}
          className="icon-end"
        >
          打开{what}“{name}”
        </ButtonLink>
      </section>
      <section className="inspector-section" aria-label="用在哪些镜头">
        <h3>用在 {shots.length} 个镜头</h3>
        <div className="canvas-uses">
          {shots.map((shot) => (
            <Button
              unlocked
              key={shot.id}
              size="small"
              onClick={() => onSelect({ kind: 'shot', id: shot.id })}
            >
              镜头 {shot.number}
            </Button>
          ))}
        </div>
      </section>
    </>
  );
}
