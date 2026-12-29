import type { VideoMode, VideoModelOption } from '@green-fruit/shared';
import { useEffect, useRef } from 'react';
import { Segmented } from '../ui/Field.tsx';
import { Select } from '../ui/Select.tsx';
import { useRealModelConfirm } from './useRealModelConfirm.ts';
import { describeModel, UnavailableModels } from './VideoModels.tsx';

/** 作品默认用哪个视频模型、哪种方式。每个镜头都可以另选。 */
export function VideoDefaults({
  workId,
  limitCents,
  savedModel,
  models,
  videoModel,
  videoMode,
  onChange,
}: {
  workId: string;
  /** 已经保存的预算上限。 */
  limitCents: number | null;
  /** 已经保存的默认模型。 */
  savedModel: string;
  models: VideoModelOption[];
  videoModel: string;
  videoMode: VideoMode;
  onChange: (change: { videoModel?: string; videoMode?: VideoMode }) => void;
}) {
  const current = models.find(({ id }) => id === videoModel);
  const confirmReal = useRealModelConfirm(workId, limitCents);
  /** 同意了、还没有保存。没有保存就离开，不算问过。 */
  const agreed = useRef<{ model: string; remember: () => void } | null>(null);
  useEffect(() => {
    if (agreed.current?.model !== savedModel) return;
    agreed.current.remember();
    agreed.current = null;
  }, [savedModel]);
  const pick = async (next: string) => {
    const agree = await confirmReal(models.find(({ id }) => id === next));
    if (!agree) return;
    agreed.current = { model: next, remember: agree.remember };
    onChange({ videoModel: next });
  };
  const mode = current?.modes.find((one) => one.mode === videoMode);
  return (
    <>
      <div className="stack">
        <Select
          label="默认的视频模型（镜头里可以另选）"
          value={videoModel}
          options={models.map(({ id, label, available }) => ({
            value: id,
            label: available ? label : `${label}（现在不能选）`,
            disabled: !available,
          }))}
          onChange={(next) => void pick(next)}
          hint={current && describeModel(current)}
        />
        <UnavailableModels models={models} />
      </div>
      {current && current.modes.length > 1 && (
        <Segmented
          label="默认的生成方式（每次生成时可以改）"
          value={videoMode}
          options={current.modes.map((one) => ({ value: one.mode, label: one.label }))}
          onChange={(next) => onChange({ videoMode: next })}
          hint={
            mode && (
              <>
                {mode.priceNote}；{mode.waitNote}
                {mode.maxWaitHours !== null && `，最晚 ${mode.maxWaitHours} 小时`}
              </>
            )
          }
        />
      )}
    </>
  );
}
