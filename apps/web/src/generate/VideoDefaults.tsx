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
  return (
    <>
      <div className="stack">
        <Select
          label="默认的视频模型（镜头里可以另选）"
          value={videoModel}
          options={models.map((model) => videoOption(model, model.label))}
          onChange={(next) => void pick(next)}
          hint={current && describeModel(current)}
        />
        <UnavailableModels models={models} />
      </div>
      <ModeChoice
        label="默认的生成方式（每次生成时可以改）"
        model={current}
        value={videoMode}
        onChange={(next) => onChange({ videoMode: next })}
      />
    </>
  );
}

/** 下拉里的一个视频模型。现在不能用的也列出来，但选不了。 */
export const videoOption = ({ id, available }: VideoModelOption, label: string) => ({
  value: id,
  label: available ? label : `${label}（现在不能选）`,
  disabled: !available,
});

/** 默认用哪种生成方式。只有一种时不用选，不显示。 */
export function ModeChoice({
  label,
  model,
  value,
  onChange,
}: {
  label: string;
  model: VideoModelOption | undefined;
  value: VideoMode;
  onChange: (mode: VideoMode) => void;
}) {
  if (!model || model.modes.length <= 1) return null;
  const mode = model.modes.find((one) => one.mode === value);
  return (
    <Segmented
      label={label}
      value={value}
      options={model.modes.map((one) => ({ value: one.mode, label: one.label }))}
      onChange={onChange}
      hint={
        mode && (
          <>
            {mode.priceNote}；{mode.waitNote}
            {mode.maxWaitHours !== null && `，最晚 ${mode.maxWaitHours} 小时`}
          </>
        )
      }
    />
  );
}
