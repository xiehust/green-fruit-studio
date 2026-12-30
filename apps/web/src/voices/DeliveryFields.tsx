import {
  DELIVERY_RANGES,
  describeDelivery,
  EMOTION_LABELS,
  EMOTIONS,
  type Emotion,
  type LineDelivery,
  markSounds,
  type PlacedSound,
  VOCAL_SOUND_LABELS,
  VOCAL_SOUNDS,
  VOCAL_SOUNDS_MAX,
  type VocalSound,
  type VoiceDelivery,
} from '@green-fruit/shared';
import { Plus, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../ui/Button.tsx';
import { Select } from '../ui/Select.tsx';

type Field = keyof VoiceDelivery;
const FIELDS: Record<
  Field,
  { label: string; values: number[]; name: (value: number) => string; low: string; high: string }
> = {
  speed: {
    label: '语速',
    values: [50, 60, 70, 80, 90, 100, 110, 120, 130, 150, 175, 200],
    name: (value) => `${value / 100} 倍`,
    low: '慢',
    high: '快',
  },
  pitch: {
    label: '音高',
    values: [-12, -9, -6, -4, -3, -2, -1, 0, 1, 2, 3, 4, 6, 9, 12],
    name: (value) => `${value > 0 ? '+' : ''}${value}`,
    low: '低',
    high: '高',
  },
  volume: {
    label: '音量',
    values: [30, 50, 70, 85, 100, 120, 150, 200, 300, 500],
    name: (value) => `${value / 100} 倍`,
    low: '轻',
    high: '响',
  },
};
/** 语速、音高和音量。usual 是没有设时照谁的，例如这个角色平常的。 */
function VoiceSelects<T extends VoiceDelivery>({
  value,
  onChange,
  usual,
}: {
  value: T;
  onChange: (value: T) => void;
  usual?: VoiceDelivery | undefined;
}) {
  return (Object.keys(FIELDS) as Field[]).map((field) => {
    const { label, values, name, low, high } = FIELDS[field];
    const { plain } = DELIVERY_RANGES[field];
    const now = value[field];
    const own = usual?.[field] ?? null;
    const describe = (one: number) =>
      `${name(one)}（${one === plain ? '原来的' : one < plain ? low : high}）`;
    // agent 写的可能不在这几种里，也列上。
    const all = [...new Set([...values, ...(now === null ? [] : [now])])].sort((a, b) => a - b);
    return (
      <Select
        key={field}
        label={label}
        value={now === null ? '' : String(now)}
        options={[
          { value: '', label: own === null ? '自动' : `自动：照角色平常的 ${name(own)}` },
          ...all.map((one) => ({ value: String(one), label: describe(one) })),
        ]}
        onChange={(next) => onChange({ ...value, [field]: next === '' ? null : Number(next) })}
      />
    );
  });
}

/** 角色平常怎么念。 */
export function UsualDelivery({
  value,
  onChange,
  isUsed,
}: {
  value: VoiceDelivery;
  onChange: (value: VoiceDelivery) => void;
  /** 选的音色用得上。 */
  isUsed: boolean;
}) {
  return (
    <fieldset className="delivery-usual">
      <legend className="field-label">平常怎么念</legend>
      <div className="delivery-fields">
        <VoiceSelects value={value} onChange={onChange} />
      </div>
      <p className="hint">
        {isUsed
          ? '他的每一句都照这个来，某一句台词里另外设了的，以那一句为准。情绪跟着剧情变，所以在台词那里一句一句设。改了之后，他以前的配音会提示可能过期。'
          : '真的音色才用得上，现在选的用不上，先设好也可以。'}
      </p>
    </fieldset>
  );
}

/** 一句台词怎么念。平常收起来，只写一句话。 */
export function LineDeliveryFields({
  name,
  text,
  value,
  usual,
  note,
  onChange,
}: {
  /** 第几句，给读屏软件听的。 */
  name: string;
  text: string;
  value: LineDelivery;
  usual: VoiceDelivery | undefined;
  /** 现在用不上时，说明为什么。 */
  note: string;
  onChange: (value: LineDelivery) => void;
}) {
  const { sounds } = value;
  const setSounds = (next: PlacedSound[]) =>
    onChange({ ...value, sounds: next.toSorted((a, b) => a.at - b.at) });
  const change = (index: number, changes: Partial<PlacedSound>) =>
    setSounds(sounds.map((one, at) => (at === index ? { ...one, ...changes } : one)));
  return (
    <details className="delivery">
      <summary>怎么念：{describeDelivery(value, text) || '自动'}</summary>
      <div className="stack">
        {note && <p className="hint">{note}</p>}
        <div className="delivery-fields">
          <Select
            label="情绪"
            value={value.emotion ?? ''}
            options={[
              { value: '', label: '自动：照台词自己配' },
              ...EMOTIONS.map((one) => ({ value: one, label: EMOTION_LABELS[one] })),
            ]}
            onChange={(next) => onChange({ ...value, emotion: (next || null) as Emotion | null })}
          />
          <VoiceSelects value={value} onChange={onChange} usual={usual} />
        </div>
        {sounds.map(({ at, sound }, index) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: 没有编号，也没有自己的状态
            key={index}
            className="delivery-sound"
          >
            <Select
              label={`${name}加的第 ${index + 1} 个声音`}
              hideLabel
              value={sound}
              options={VOCAL_SOUNDS.map((one) => ({ value: one, label: VOCAL_SOUND_LABELS[one] }))}
              onChange={(next: VocalSound) => change(index, { sound: next })}
            />
            <Select
              label={`${name}第 ${index + 1} 个声音放在哪里`}
              hideLabel
              value={String(Math.min(at, text.length))}
              options={placesIn(text, at)}
              onChange={(next) => change(index, { at: Number(next) })}
            />
            <IconButton
              icon={Trash2}
              size="small"
              label={`去掉${name}的${VOCAL_SOUND_LABELS[sound]}`}
              onClick={() => setSounds(sounds.filter((_, other) => other !== index))}
            />
          </div>
        ))}
        {sounds.length > 0 && <p className="delivery-preview">{markSounds(text, sounds)}</p>}
        {sounds.length < VOCAL_SOUNDS_MAX && (
          <div>
            <Button
              size="small"
              icon={Plus}
              onClick={() => setSounds([...sounds, { at: 0, sound: 'laugh' }])}
            >
              加一声笑、喘气或叹气
            </Button>
          </div>
        )}
        <p className="hint">
          只影响配音，台词和字幕一个字都不变。保存之后，用下面写着价钱的按钮重做一次，就能听到。
        </p>
      </div>
    </details>
  );
}

/** 能放在哪里：开头、每个标点后面、最后。放在别处的也列上。 */
function placesIn(text: string, now: number) {
  const stops = [...text.matchAll(/[，。！？、；：…—,.!?;:]+/g)].map(
    ({ index, 0: mark }) => index + mark.length,
  );
  const places = [...new Set([0, ...stops, Math.min(now, text.length), text.length])].sort(
    (a, b) => a - b,
  );
  return places.map((at, index) => ({
    value: String(at),
    label:
      at === 0
        ? '放在开头'
        : at === text.length
          ? '放在最后'
          : `放在“${[...text.slice(places[index - 1], at)].slice(-8).join('')}”后面`,
  }));
}
