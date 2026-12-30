import {
  CAPTION_PLACE_LABELS,
  CAPTION_PLACES,
  CAPTION_SIZE_LABELS,
  CAPTION_SIZES,
  type FinalSettings,
} from '@green-fruit/shared';
import { Segmented, Switch } from '../ui/Field.tsx';

/** 字幕的样子，开头结尾的渐变，和“AI 生成”。 */
export function CaptionPanel({
  form: { captions, fadesIn, fadesOut, labeled },
  onChange,
}: {
  form: FinalSettings;
  onChange: (changes: Partial<FinalSettings>) => void;
}) {
  const change = (changes: Partial<FinalSettings['captions']>) =>
    onChange({ captions: { ...captions, ...changes } });
  return (
    <>
      <div className="inspector-section">
        <Switch checked={captions.shown} onChange={(shown) => change({ shown })}>
          把字幕印在画面上
        </Switch>
        {captions.shown && (
          <>
            <Segmented
              label="大小"
              value={captions.size}
              options={CAPTION_SIZES.map((value) => ({ value, label: CAPTION_SIZE_LABELS[value] }))}
              onChange={(size) => change({ size })}
            />
            <Segmented
              label="位置"
              hint="竖屏靠下时，也在平台的标题和按钮上面。"
              value={captions.place}
              options={CAPTION_PLACES.map((value) => ({
                value,
                label: CAPTION_PLACE_LABELS[value],
              }))}
              onChange={(place) => change({ place })}
            />
          </>
        )}
      </div>
      <div className="inspector-section">
        <Switch checked={fadesIn} onChange={(next) => onChange({ fadesIn: next })}>
          开头从黑渐渐出来
        </Switch>
        <Switch checked={fadesOut} onChange={(next) => onChange({ fadesOut: next })}>
          结尾渐渐变黑
        </Switch>
      </div>
      <div className="inspector-section">
        <Switch checked={labeled} onChange={(next) => onChange({ labeled: next })}>
          左上角标明“AI 生成”
        </Switch>
        <p className={labeled ? 'hint' : 'hint warn'}>
          {labeled
            ? '平台要求标明内容是 AI 生成的。'
            : '平台要求标明内容是 AI 生成的。关掉之后，发布时要自己在平台上声明。'}
        </p>
      </div>
    </>
  );
}
