import type { OpeningUse, SegmentPreview } from '@green-fruit/shared';
import { api } from '../api.ts';
import { Picture } from '../MediaPlayer.tsx';
import { Problem } from '../Problems.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { useAction } from '../useAction.ts';
import './opening.css';

type Plate = 'auto' | 'with' | 'without';
const PLATES: Record<Plate, boolean | null> = { auto: null, with: true, without: false };

/** 以前选好了开场图的镜头，从它开始拍还是照老办法，见 ADR 0035。选了马上保存。没有选过开场图的不显示。 */
export function OpeningPicker({
  preview: { opening },
  onChanged,
}: {
  preview: SegmentPreview;
  onChanged: () => Promise<unknown>;
}) {
  const { run, busy, problem } = useAction();
  if (!opening) return null;
  const { shotId, number, mediaId, use, isUsed, why, plate } = opening;
  const pick = (changed: Partial<OpeningUse>) => {
    const next = { ...use, ...changed };
    if (busy || JSON.stringify(next) === JSON.stringify(use)) return;
    void run('换拍的方式', async () => {
      try {
        await api('POST', `/api/shots/${shotId}/opening-use`, { body: { ...next, replaces: use } });
      } finally {
        await onChanged();
      }
    });
  };
  return (
    <section className="stack start-frame" aria-label="开场图">
      <div className="start-choices">
        <Picture id={mediaId} width={320} />
        <Select
          label="从哪里开始拍"
          value={use.fromOpening ? 'opening' : 'usual'}
          options={[
            { value: 'opening', label: `从选好的开场图开始（第 ${number} 张）` },
            { value: 'usual', label: '照老办法拍，不用开场图' },
          ]}
          onChange={(value) => pick({ fromOpening: value === 'opening' })}
          hint={
            use.fromOpening
              ? '第一帧就是这张图，人和地方都照它。现在不再出新的开场图，不想照它就选照老办法拍。'
              : '照定稿的角色图和地点图拍，开场是什么样由模型定。'
          }
        />
        {isUsed && (
          <Select
            label="一起带着空景"
            value={use.withPlate === null ? 'auto' : use.withPlate ? 'with' : 'without'}
            options={[
              {
                value: 'auto',
                label: `照景别自动${use.withPlate === null ? `：这次${plate.isSent ? '带' : '不带'}` : ''}`,
              },
              { value: 'with', label: '带着' },
              { value: 'without', label: '不带' },
            ]}
            onChange={(value) => pick({ withPlate: PLATES[value as Plate] })}
            hint="中景和更远的带着，地方更稳；特写不带，带了镜头会自己往后拉。"
          />
        )}
      </div>
      {why && (
        <Notice tone="warning">
          <p>{why}。现在提交，会照老办法拍。</p>
        </Notice>
      )}
      <Problem text={problem} />
    </section>
  );
}
