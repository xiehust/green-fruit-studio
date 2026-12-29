import type { SegmentPreview, VideoModelOption } from '@green-fruit/shared';
import { api } from '../api.ts';
import { Problem } from '../Problems.tsx';
import { Select } from '../ui/Select.tsx';
import { useAction } from '../useAction.ts';
import { useRealModelConfirm } from './useRealModelConfirm.ts';
import { describeModel, UnavailableModels } from './VideoModels.tsx';

/** 这一段用哪个视频模型。选了马上保存，和正在写的文字无关。 */
export function ModelPicker({
  segmentId,
  workId,
  limitCents,
  preview,
  models,
  onChanged,
}: {
  segmentId: string;
  workId: string;
  /** 作品的预算上限。 */
  limitCents: number | null;
  preview: SegmentPreview;
  models: VideoModelOption[];
  /** 不管成不成功都调用；isPicked 表示真的按这里选的换好了。 */
  onChanged: (isPicked: boolean) => Promise<unknown>;
}) {
  const { run, busy, problem } = useAction();
  const { own, workDefault } = preview.modelChoice;
  const current = models.find(({ id }) => id === preview.videoModel);
  const nameOf = (id: string) => models.find((model) => model.id === id)?.label ?? '已经没有的模型';
  const confirmReal = useRealModelConfirm(workId, limitCents);
  const pick = async (value: string) => {
    const videoModel = value || null;
    if (busy || videoModel === own) return;
    const next = models.find(({ id }) => id === (videoModel ?? workDefault));
    const agree = await confirmReal(next);
    if (!agree) return;
    await run('换模型', async () => {
      let isPicked = false;
      try {
        await api('POST', `/api/segments/${segmentId}/video-model`, {
          body: { videoModel, replaces: own },
        });
        agree.remember();
        isPicked = true;
      } finally {
        await onChanged(isPicked);
      }
    });
  };
  return (
    <div className="stack">
      <Select
        label="视频模型"
        value={own ?? ''}
        options={[
          { value: '', label: `跟作品的默认：${nameOf(workDefault)}` },
          ...models.map(({ id, label, available }) => ({
            value: id,
            label: available ? label : `${label}（现在不能选）`,
            disabled: !available,
          })),
        ]}
        onChange={(value) => void pick(value)}
        hint={current && describeModel(current)}
      />
      <UnavailableModels models={models} />
      <Problem text={problem} />
    </div>
  );
}
