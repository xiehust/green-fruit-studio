import type { SegmentPreview, VideoModelOption } from '@green-fruit/shared';
import { ApiFailure, api } from '../api.ts';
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
  /** 不管成不成功都调用；picked 是人在这里选的模型，没有换成时为 null。 */
  onChanged: (picked: string | null) => Promise<unknown>;
}) {
  const { run, busy, problem } = useAction();
  const { own, workDefault } = preview.modelChoice;
  const current = models.find(({ id }) => id === preview.videoModel);
  const nameOf = (id: string) => models.find((model) => model.id === id)?.label ?? '已经没有的模型';
  const confirmReal = useRealModelConfirm(workId, limitCents);
  const pick = async (value: string) => {
    const videoModel = value || null;
    if (busy || videoModel === own) return;
    // 选“跟作品的默认”时，选的就是上面写着的那个。
    const target = videoModel ?? workDefault;
    const next = models.find(({ id }) => id === target);
    const agree = await confirmReal(next);
    if (!agree) return;
    await run('换模型', async () => {
      let picked: string | null = null;
      try {
        await api('POST', `/api/segments/${segmentId}/video-model`, {
          body: { videoModel, replaces: own },
        });
        agree.remember();
        picked = target;
      } catch (error) {
        // 没收到回答的，可能已经换好了。
        if (error instanceof ApiFailure && error.uncertain) picked = target;
        throw error;
      } finally {
        await onChanged(picked);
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
