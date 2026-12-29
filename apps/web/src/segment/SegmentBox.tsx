import type { NeighborSegment, RegroupInput, Shot } from '@green-fruit/shared';
import { Combine, Scissors } from 'lucide-react';
import { useState } from 'react';
import { shotsLabel } from '../batch/words.ts';
import { Button } from '../ui/Button.tsx';
import { RegroupDialog } from './RegroupDialog.tsx';
import { mergeInput, SEGMENT_BOX, splitInput } from './regroup.ts';

/** 这个镜头和谁一起生成：和前后的合成一段，或者拆开。 */
export function SegmentBox({
  shot,
  unsaved,
  onChanged,
}: {
  /** 已保存的内容。 */
  shot: Pick<Shot, 'id' | 'segment' | 'neighbors'>;
  /** 页面里有没保存的改动。改完分法要重新读取整页，所以先请人保存。 */
  unsaved: boolean;
  onChanged: () => void;
}) {
  const { segment, neighbors } = shot;
  const { before, after } = neighbors;
  /** 收起时留着内容，对话框淡出时才不会变空。 */
  const [asked, setAsked] = useState<{ title: string; input: RegroupInput } | null>(null);
  const [open, setOpen] = useState(false);
  const ask = (title: string, input: RegroupInput) => {
    setAsked({ title, input });
    setOpen(true);
  };
  const merge = (...parts: NeighborSegment[]) =>
    ask(`${shotsLabel(parts.flatMap(({ shots }) => shots))} 合成一段`, mergeInput(parts));
  const several = segment.shots.length > 1;
  if (!several && !before && !after) return null;
  return (
    <section id={SEGMENT_BOX} tabIndex={-1} className="inspector-section" aria-label="和谁一起生成">
      <h2>和谁一起生成</h2>
      <p className="muted">
        {several
          ? `${shotsLabel(segment.shots)} 合成了一段，一次生成。候选、选用和开场站位都是整段的。`
          : '这个镜头自己一段。太短的镜头和前后的合成一段，可以省钱。'}
      </p>
      <div className="actions">
        {before && (
          <Button
            size="small"
            icon={Combine}
            disabled={unsaved}
            onClick={() => merge(before, segment)}
          >
            和前面的{shotsLabel(before.shots)} 合成一段
          </Button>
        )}
        {after && (
          <Button
            size="small"
            icon={Combine}
            disabled={unsaved}
            onClick={() => merge(segment, after)}
          >
            和后面的{shotsLabel(after.shots)} 合成一段
          </Button>
        )}
        {several && (
          <Button
            size="small"
            icon={Scissors}
            disabled={unsaved}
            onClick={() => ask(`拆开${shotsLabel(segment.shots)}`, splitInput(segment))}
          >
            拆开，每个镜头一段
          </Button>
        )}
      </div>
      {unsaved && <p className="muted">有没保存的改动，先保存才能改。</p>}
      {asked && (
        <RegroupDialog open={open} {...asked} onClose={() => setOpen(false)} onDone={onChanged} />
      )}
    </section>
  );
}
