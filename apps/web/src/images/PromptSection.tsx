import {
  type AutoPrompt,
  IMAGE_TEXT_MAX_LENGTH,
  type ImageGeneration,
  type ManualPrompt,
  type PromptReach,
  type Reference,
} from '@green-fruit/shared';
import { Languages } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { formatYuan } from '../money.ts';
import { PriceHold } from '../PriceHold.tsx';
import { Button } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';

/** 发给图片模型的英文，平时收着。改过任何一处，就一直用改过的，直到主人改回自动的。 */
export function PromptSection({
  open,
  reference,
  state: { model, writer, draft },
  auto,
  isCurrent,
  layout,
  finish,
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
  /** 自动整理好的英文。还没有整理过时为 null。 */
  auto: AutoPrompt | null;
  /** 它是按现在的描述写的，出图时直接用。 */
  isCurrent: boolean;
  /** 自动排在最前面的，跟着底图变。 */
  layout: string;
  /** 自动排在最后面的。 */
  finish: string;
  manual: ManualPrompt | null;
  readOnly: boolean;
  canWrite: boolean;
  onEdit: (prompt: ManualPrompt) => void;
  /** 不用改过的了。 */
  onAutomatic: () => void;
  onWrite: () => void;
}) {
  // 只看得清前面一小段的，才要数。
  const reach = useReach(model.language === 'en' ? manual : null);
  const price = writer?.cents == null ? '只记用量' : `约 ${formatYuan(writer.cents)}`;
  const shown = manual ?? {
    description: auto?.description ?? '',
    layout,
    finish,
    avoid: auto?.avoid ?? draft.avoid,
  };
  const change = (part: Partial<ManualPrompt>) =>
    onEdit({
      ...{ description: shown.description, layout: shown.layout },
      ...{ finish: shown.finish, avoid: shown.avoid },
      ...part,
    });
  const isWaiting = manual === null && !isCurrent;
  const isDirect = model.language === 'zh';
  const words = isDirect ? CHINESE : ENGLISH;
  const text = { maxLength: IMAGE_TEXT_MAX_LENGTH, readOnly, lang: isDirect ? 'zh-CN' : 'en' };
  return (
    <details className="image-prompt" open={open}>
      <summary>
        提示词
        <span className="muted">
          {manual
            ? '用的是你改过的'
            : isCurrent
              ? isDirect
                ? '照你写的描述拼好，不用管它'
                : '自动整理好的英文，不用管它'
              : '出图时自动整理成英文，不用管它'}
        </span>
      </summary>
      <div className="stack">
        <div className="image-prompt-note">
          <p className="muted">
            {isDirect
              ? '直接用你写的中文。带上参考图时，图片模型还会自己改写一遍，改成了什么写在“怎么画的”里。'
              : '图片模型只认英文。'}
            {manual
              ? '你改过，所以不再自动整理。'
              : auto === null
                ? '还没有整理过，出图时会先整理。'
                : isCurrent
                  ? '改了任何一处，之后就用你改过的。'
                  : '描述改过了，下面还是以前的，出图时会重新整理。'}
          </p>
          {manual && (
            <Button size="small" onClick={onAutomatic}>
              {isDirect ? '改回照描述拼的' : '改回自动整理的'}
            </Button>
          )}
        </div>
        {isWaiting && writer && !model.simulated && (
          <PriceHold
            offer={{
              text: `${writer.label}，${price}`,
              items: null,
              isReal: true,
              // 这里没有可以选的，变了都要停。
              isPicked: false,
              choice: '',
              facts: {},
            }}
          >
            <div className="actions">
              <Button
                size="small"
                icon={Languages}
                variant="paid"
                disabled={!canWrite}
                onClick={onWrite}
              >
                先整理出来看看，{price}
              </Button>
            </div>
          </PriceHold>
        )}
        <TextArea
          {...text}
          label={`${reference.kind === 'look' ? '长什么样，穿什么' : '是什么地方'}${words.suffix}`}
          hint={words.description}
          rows={3}
          value={shown.description}
          onChange={(description) => change({ description })}
          placeholder={words[reference.kind]}
        />
        <TooFar phrases={reach.description} />
        <TextArea
          {...text}
          label={`不要出现的${words.suffix}`}
          value={shown.avoid}
          onChange={(avoid) => change({ avoid })}
        />
        <TooFar phrases={reach.avoid} />
        <TextArea
          {...text}
          label={isDirect ? '画什么，图1 有什么用' : '画什么，什么画风（英文）'}
          hint={words.layout}
          value={shown.layout}
          onChange={(next) => change({ layout: next })}
        />
        <TextArea
          {...text}
          label={isDirect ? '画风、背景和质感' : '背景和质感（英文）'}
          hint={words.finish}
          value={shown.finish}
          onChange={(next) => change({ finish: next })}
        />
      </div>
    </details>
  );
}

const ENGLISH = {
  suffix: '（英文）',
  description:
    '用逗号隔开的短语，图片模型只看得清前面一小段，所以要紧的写在前面，或者写成 (red scarf:1.4)，数字最多 1.6 左右。',
  layout: '加在最前面，越短越好，后面才写得下长什么样。',
  finish: '加在最后面，写不下时图片模型看不到它，也不要紧。',
  look: 'young woman aged 20, (long straight black hair:1.4), (beige wool coat:1.5), white sneakers',
  location: 'old railway platform after rain, night, (one warm lamp:1.3), rusty bench',
};
const CHINESE = {
  suffix: '',
  description: '写看得见的就行，越具体越好。',
  layout: '加在最前面。图1 是照着画的那张，编号不要改。',
  finish: '加在描述后面。',
  look: '二十岁左右的女生，黑色长直发，米色羊毛大衣，白色运动鞋',
  location: '雨后的旧站台，夜里，一盏暖色的灯，生锈的长椅',
};

const TooFar = ({ phrases }: { phrases: readonly string[] }) => (
  <div role="status">
    {phrases.length > 0 && (
      <p className="warning-text">
        排得太靠后，图片模型可能看不到：{phrases.join('、')}。可以挪到前面，或者删掉别的。
      </p>
    )}
  </div>
);

const NOTHING: PromptReach = { description: [], avoid: [] };
/** 主人改过的英文里，哪几样排得太靠后。停下来才数；没有数成就不提，不影响出图。 */
function useReach(manual: ManualPrompt | null): PromptReach {
  const [reach, setReach] = useState(NOTHING);
  const text =
    manual &&
    JSON.stringify({
      ...{ layout: manual.layout, description: manual.description, avoid: manual.avoid },
    });
  useEffect(() => {
    if (text === null) return setReach(NOTHING);
    let isLatest = true;
    const timer = setTimeout(() => {
      api<PromptReach>('POST', '/api/prompt-reach', { body: JSON.parse(text), isRead: true })
        .then((next) => isLatest && setReach(next))
        .catch(() => isLatest && setReach(NOTHING));
    }, 400);
    return () => {
      isLatest = false;
      clearTimeout(timer);
    };
  }, [text]);
  return reach;
}
