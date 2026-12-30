import {
  IMAGE_TEXT_MAX_LENGTH,
  type ImageGeneration,
  type ManualPrompt,
  type Reference,
} from '@green-fruit/shared';
import { Button } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';

/** 发给图片模型的提示词，平时收着。改过任何一处，就一直用改过的，直到主人改回照描述拼的。 */
export function PromptSection({
  reference,
  draft,
  layout,
  finish,
  manual,
  onEdit,
  onAutomatic,
}: {
  reference: Reference;
  draft: ImageGeneration['draft'];
  /** 自动排在最前面的，跟着底图变。 */
  layout: string;
  /** 自动排在最后面的。 */
  finish: string;
  manual: ManualPrompt | null;
  onEdit: (prompt: ManualPrompt) => void;
  /** 不用改过的了。 */
  onAutomatic: () => void;
}) {
  const { description, avoid } = manual ?? draft;
  const shown = { description, avoid, layout, finish, ...manual };
  const change = (part: Partial<ManualPrompt>) =>
    onEdit({
      ...{ description: shown.description, layout: shown.layout },
      ...{ finish: shown.finish, avoid: shown.avoid },
      ...part,
    });
  return (
    <details className="image-prompt">
      <summary>
        提示词
        <span className="muted">{manual ? '用的是你改过的' : '照你写的描述拼好，不用管它'}</span>
      </summary>
      <div className="stack">
        <div className="image-prompt-note">
          <p className="muted">
            直接用你写的中文。图片模型还会自己改写一遍，改成了什么写在“怎么画的”里。
            {manual ? '你改过，所以不再跟着描述变。' : '改了任何一处，之后就用你改过的。'}
          </p>
          {manual && (
            <Button size="small" onClick={onAutomatic}>
              改回照描述拼的
            </Button>
          )}
        </div>
        <TextArea
          label={reference.kind === 'look' ? '长什么样，穿什么' : '是什么地方'}
          hint="写看得见的就行，越具体越好。"
          rows={3}
          maxLength={IMAGE_TEXT_MAX_LENGTH}
          value={shown.description}
          onChange={(next) => change({ description: next })}
          placeholder={EXAMPLES[reference.kind]}
        />
        <TextArea
          label="不要出现的"
          maxLength={IMAGE_TEXT_MAX_LENGTH}
          value={shown.avoid}
          onChange={(next) => change({ avoid: next })}
        />
        <TextArea
          label="画什么，图1 有什么用"
          hint="加在最前面。图1 是照着画的那张，编号不要改。"
          maxLength={IMAGE_TEXT_MAX_LENGTH}
          value={shown.layout}
          onChange={(next) => change({ layout: next })}
        />
        <TextArea
          label="画风、背景和质感"
          hint="加在描述后面。"
          maxLength={IMAGE_TEXT_MAX_LENGTH}
          value={shown.finish}
          onChange={(next) => change({ finish: next })}
        />
      </div>
    </details>
  );
}

const EXAMPLES = {
  look: '二十岁左右的女生，黑色长直发，米色羊毛大衣，白色运动鞋',
  location: '雨后的旧站台，夜里，一盏暖色的灯，生锈的长椅',
};
