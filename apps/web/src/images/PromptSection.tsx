import {
  IMAGE_TEXT_MAX_LENGTH,
  type ImageGeneration,
  type ManualPrompt,
  type Reference,
} from '@green-fruit/shared';
import { Languages } from 'lucide-react';
import { formatYuan } from '../money.ts';
import { PriceHoldNotice, usePriceHold } from '../PriceHold.tsx';
import { Button } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';

/** 发给图片模型的英文，平时收着。改过任何一处，就一直用改过的，直到主人改回自动的。 */
export function PromptSection({
  open,
  reference,
  state: { model, writer, draft },
  layout,
  manual,
  readOnly,
  canWrite,
  onEdit,
  onAutomatic,
  onWrite,
}: {
  open: boolean;
  reference: Reference;
  state: ImageGeneration;
  /** 自动的版式和画法，跟着底图变。 */
  layout: string;
  manual: ManualPrompt | null;
  readOnly: boolean;
  canWrite: boolean;
  onEdit: (prompt: ManualPrompt) => void;
  /** 不用改过的了。 */
  onAutomatic: () => void;
  onWrite: () => void;
}) {
  const { auto } = draft;
  const price = writer?.cents == null ? '只记用量' : `约 ${formatYuan(writer.cents)}`;
  const hold = usePriceHold({
    text: writer && `${writer.label}，${price}`,
    key: `${writer?.label} ${price}`,
    isReal: true,
    choice: '',
  });
  const shown = manual ?? {
    description: auto?.description ?? '',
    layout,
    avoid: auto?.avoid ?? draft.avoid,
  };
  const change = (part: Partial<ManualPrompt>) =>
    onEdit({
      ...{ description: shown.description, layout: shown.layout, avoid: shown.avoid },
      ...part,
    });
  const isWaiting = manual === null && !auto?.current;
  const text = { maxLength: IMAGE_TEXT_MAX_LENGTH, readOnly, lang: 'en' };
  return (
    <details className="image-prompt" open={open}>
      <summary>
        提示词
        <span className="muted">
          {manual
            ? '用的是你改过的'
            : auto?.current
              ? '自动整理好的英文，不用管它'
              : '出图时自动整理成英文，不用管它'}
        </span>
      </summary>
      <div className="stack">
        <div className="image-prompt-note">
          <p className="muted">
            图片模型只认英文。
            {manual
              ? '你改过，所以不再自动整理。'
              : auto === null
                ? '还没有整理过，出图时会先整理。'
                : auto.current
                  ? '改了任何一处，之后就用你改过的。'
                  : '描述改过了，下面还是以前的，出图时会重新整理。'}
          </p>
          {manual && (
            <Button size="small" onClick={onAutomatic}>
              改回自动整理的
            </Button>
          )}
          {isWaiting && writer && !model.simulated && (
            <Button
              size="small"
              icon={Languages}
              variant="paid"
              disabled={!canWrite || hold.isHeld}
              onClick={() => {
                hold.forget();
                onWrite();
              }}
            >
              先整理出来看看，{price}
            </Button>
          )}
        </div>
        {isWaiting && !model.simulated && <PriceHoldNotice hold={hold} />}
        <TextArea
          {...text}
          label={reference.kind === 'look' ? '长什么样，穿什么（英文）' : '是什么地方（英文）'}
          hint="用逗号隔开的短语。要紧的写成 (red scarf:1.4)，数字越大越听话，最多 1.6 左右。"
          rows={3}
          value={shown.description}
          onChange={(description) => change({ description })}
          placeholder={
            reference.kind === 'look'
              ? 'young woman aged 20, (long straight black hair:1.4), (beige wool coat:1.5), white sneakers'
              : 'old railway platform after rain, night, (one warm lamp:1.3), rusty bench'
          }
        />
        <TextArea
          {...text}
          label="不要出现的（英文）"
          value={shown.avoid}
          onChange={(avoid) => change({ avoid })}
        />
        <TextArea
          {...text}
          label="版式和画法（英文）"
          hint="加在最前面，按作品的画风类型写。"
          value={shown.layout}
          onChange={(next) => change({ layout: next })}
        />
      </div>
    </details>
  );
}
