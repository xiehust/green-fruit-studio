import {
  CAMERA_MOVE_LABELS,
  CAMERA_MOVES,
  type CastMember,
  type Character,
  describeDelivery,
  type EnglishSource,
  type Line,
  type LineDelivery,
  moveSounds,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_DETAIL_MAX_LENGTH,
  SHOT_SIZE_LABELS,
  SHOT_SIZES,
  SHOT_TEXT_LABELS,
  type Shot,
  type ShotEnglish,
  type ShotTextField,
  SPEECH_PAUSE_MS,
  seconds,
} from '@green-fruit/shared';
import { Plus, X } from 'lucide-react';
import { ImageThumb } from './MediaPlayer.tsx';
import { Button, IconButton } from './ui/Button.tsx';
import { Segmented, TextArea, TextField } from './ui/Field.tsx';
import { Menu, MenuItem } from './ui/Menu.tsx';
import { Select } from './ui/Select.tsx';

export interface ShotForm extends Record<ShotTextField, string> {
  durationSeconds: string;
  /** 空字符串表示没有选。 */
  size: string;
  cameraMove: string;
  cast: CastMember[];
  lines: Line[];
  /** source 是写英文时看着的中文，还没有写过时为 null。 */
  english: Pick<ShotEnglish, 'text' | 'sound' | 'tones'> & { source: EnglishSource | null };
}

export const toShotForm = (shot: Shot): ShotForm => ({
  durationSeconds: seconds(shot.durationMs),
  size: shot.size ?? '',
  cameraMove: shot.cameraMove ?? '',
  action: shot.action,
  cameraPosition: shot.cameraPosition,
  lens: shot.lens,
  composition: shot.composition,
  eyeline: shot.eyeline,
  focus: shot.focus,
  cast: shot.cast,
  lines: shot.lines,
  english: shot.english ?? { text: '', sound: '', source: null },
});

/** 只提交改过的字段。 */
export function toShotChanges(form: ShotForm, saved: Shot) {
  if (!/^\d{1,3}(\.\d)?$/.test(form.durationSeconds.trim())) {
    return { problem: '时长请填写秒数，例如 5' };
  }
  const next = {
    english: toEnglish(form),
    durationMs: Math.round(Number(form.durationSeconds) * 1000),
    size: form.size || null,
    cameraMove: form.cameraMove || null,
    action: form.action.trim(),
    cameraPosition: form.cameraPosition.trim(),
    lens: form.lens.trim(),
    composition: form.composition.trim(),
    eyeline: form.eyeline.trim(),
    focus: form.focus.trim(),
    cast: form.cast,
    lines: form.lines.map((line) => {
      const text = line.text.trim();
      return { ...line, text, tone: line.tone.trim(), delivery: withText(line, text) };
    }),
  };
  const changed = Object.entries(next).filter(
    ([field, value]) => JSON.stringify(value) !== JSON.stringify(saved[field as keyof Shot]),
  );
  return { changes: Object.fromEntries(changed) };
}

/** 都没有写时为 null。可以只写声音和语气，补现场声、重说台词时用。 */
function toEnglish({ english, lines }: ShotForm): ShotEnglish | null {
  const [text, sound] = [english.text.trim(), english.sound.trim()];
  // 已经去掉的台词，它的语气也不要。
  const tones = (english.tones ?? []).flatMap(({ lineId, tone }) =>
    tone.trim() && lines.some(({ id }) => id === lineId) ? [{ lineId, tone: tone.trim() }] : [],
  );
  if (!english.source || !(text || sound || tones.length > 0)) return null;
  return { text, sound, ...(tones.length > 0 ? { tones } : {}), source: english.source };
}

/** 台词改了字之后的念法：插在里面的笑声之类，还在原来那几个字旁边。 */
export const withText = ({ text, delivery }: Line, next: string): LineDelivery =>
  delivery.sounds.length === 0 || text === next
    ? delivery
    : { ...delivery, sounds: moveSounds(text, next, delivery.sounds) };

/** 按显示的样子列出镜头内容，用来说明别人改了什么。 */
export function describeShot(shot: Shot, characters: Character[]) {
  const nameOf = (id: string) => characters.find((one) => one.id === id)?.name ?? '未知角色';
  const texts = Object.entries(SHOT_TEXT_LABELS) as [ShotTextField, string][];
  return [
    { label: '时长', value: `${seconds(shot.durationMs)} 秒` },
    { label: '景别', value: shot.size ? SHOT_SIZE_LABELS[shot.size] : '' },
    { label: '运镜', value: shot.cameraMove ? CAMERA_MOVE_LABELS[shot.cameraMove] : '' },
    ...texts.map(([field, label]) => ({ label, value: shot[field] })),
    { label: '英文的拍摄说明', value: shot.english?.text ?? '' },
    { label: '要有的声音', value: shot.english?.sound ?? '' },
    {
      label: '台词的语气（英文）',
      value: (shot.english?.tones ?? []).map(({ tone }) => tone).join('；'),
    },
    {
      label: '出场角色',
      value: shot.cast.map((member) => castLabel(member, characters)).join('、'),
    },
    {
      label: '台词',
      value: shot.lines
        .map(({ characterId, text, tone, offscreen, pauseMs, delivery }) => {
          const pause = pauseMs !== SPEECH_PAUSE_MS && `先停 ${seconds(pauseMs)} 秒`;
          const how = describeDelivery(delivery, text);
          const notes = [offscreen && '画外音', tone, pause, how && `念的时候${how}`]
            .filter(Boolean)
            .join('，');
          return `${nameOf(characterId)}${notes && `（${notes}）`}：${text}`;
        })
        .join('；'),
    },
  ];
}

function castLabel({ characterId, lookId }: CastMember, characters: Character[]): string {
  const character = characters.find((one) => one.id === characterId);
  const look = character?.looks.find((one) => one.id === lookId);
  return `${character?.name ?? '未知角色'} · ${look?.name ?? '未知造型'}`;
}

interface Props {
  form: ShotForm;
  onChange: (form: ShotForm) => void;
}

const UNSET = { value: '', label: '不指定' };

/** 常用的几项。cameraNote 写明选的景别和运镜现在算不算数。 */
export function MainFields({
  form,
  onChange,
  cameraNote = '',
  hasDuration = true,
}: Props & {
  cameraNote?: string;
  /** MV 的长短由歌里的切点定，不在这里填。 */
  hasDuration?: boolean;
}) {
  return (
    <>
      <TextArea
        label={SHOT_TEXT_LABELS.action}
        value={form.action}
        onChange={(action) => onChange({ ...form, action })}
        maxLength={SHOT_ACTION_MAX_LENGTH}
        rows={3}
        placeholder="这几秒里看得见的动作，例如：阿栀缓慢抬起伞沿，看向右边的陆沉"
      />
      <SizeField value={form.size} onChange={(size) => onChange({ ...form, size })} />
      <div className="columns">
        <Select
          label="运镜"
          value={form.cameraMove}
          options={[
            UNSET,
            ...CAMERA_MOVES.map((move) => ({ value: move, label: CAMERA_MOVE_LABELS[move] })),
          ]}
          onChange={(cameraMove) => onChange({ ...form, cameraMove })}
        />
        {hasDuration && (
          <TextField
            label="时长（秒）"
            value={form.durationSeconds}
            onChange={(durationSeconds) => onChange({ ...form, durationSeconds })}
            inputMode="decimal"
            required
          />
        )}
      </div>
      {cameraNote && <p className="hint">{cameraNote}</p>}
    </>
  );
}

/** 景别，从远到近排开。可以不指定，由模型决定。 */
function SizeField({ value, onChange }: { value: string; onChange: (size: string) => void }) {
  return (
    <div className="size-field">
      <Segmented
        label="景别"
        value={value}
        options={SHOT_SIZES.map((size) => ({ value: size, label: SHOT_SIZE_LABELS[size] }))}
        onChange={onChange}
      />
      {value !== '' && (
        <Button size="small" variant="quiet" onClick={() => onChange('')}>
          不指定景别
        </Button>
      )}
    </div>
  );
}
const DETAILS: { field: ShotTextField; placeholder: string }[] = [
  { field: 'cameraPosition', placeholder: '对着谁、什么角度，例如：平视，正对阿栀' },
  { field: 'lens', placeholder: '例如：85mm 长焦，浅景深' },
  { field: 'composition', placeholder: '例如：三分法，人物在左侧' },
  { field: 'eyeline', placeholder: '看向哪里，例如：陆沉的脸' },
  { field: 'focus', placeholder: '例如：手里的红伞' },
];

/** 不常用的画面字段，默认收起。 */
export function DetailFields({ form, onChange }: Props) {
  return (
    <details>
      <summary>更多画面设置（都可以留空）</summary>
      <div className="fields">
        {DETAILS.map(({ field, placeholder }) => (
          <TextField
            key={field}
            label={SHOT_TEXT_LABELS[field]}
            value={form[field]}
            onChange={(value) => onChange({ ...form, [field]: value })}
            maxLength={SHOT_DETAIL_MAX_LENGTH}
            placeholder={placeholder}
          />
        ))}
      </div>
    </details>
  );
}

const lookOf = ({ characterId, lookId }: CastMember, characters: Character[]) =>
  characters.find((one) => one.id === characterId)?.looks.find((one) => one.id === lookId);

/** 出场角色和各自的造型。 */
export function CastFields({ form, onChange, characters }: Props & { characters: Character[] }) {
  const { cast } = form;
  const options = characters
    .filter((one) => !one.disabledAt && !cast.some((member) => member.characterId === one.id))
    .flatMap((character) =>
      character.looks
        .filter((look) => !look.disabledAt)
        .map((look) => ({ characterId: character.id, lookId: look.id, status: look.status })),
    );
  return (
    <fieldset className="field">
      <legend>出场角色</legend>
      {cast.length === 0 && <p className="hint">没有人出场，是空镜头。</p>}
      <div className="cast">
        {cast.map((member) => {
          const label = castLabel(member, characters);
          return (
            <span key={member.characterId} className="cast-member">
              <ImageThumb imageId={lookOf(member, characters)?.imageId ?? null} />
              {label}
              <IconButton
                icon={X}
                size="small"
                label={`移除${label}`}
                onClick={() => onChange({ ...form, cast: cast.filter((one) => one !== member) })}
              />
            </span>
          );
        })}
        <Menu
          trigger={
            <Button size="small" icon={Plus} disabled={options.length === 0}>
              添加出场角色
            </Button>
          }
        >
          {options.map(({ characterId, lookId, status }) => (
            <MenuItem
              key={lookId}
              note={status === 'none' && '还没定稿'}
              onSelect={() => onChange({ ...form, cast: [...cast, { characterId, lookId }] })}
            >
              {castLabel({ characterId, lookId }, characters)}
            </MenuItem>
          ))}
        </Menu>
      </div>
    </fieldset>
  );
}

/** 新加的一句默认由谁说：和上一句的人轮换，双人对白就不用每句都改。只有一个人时还是这个人。 */
export function nextSpeaker({ lines, cast }: Pick<ShotForm, 'lines' | 'cast'>): string | undefined {
  const last = lines.at(-1)?.characterId;
  const others = [
    ...lines.map((line) => line.characterId).reverse(),
    ...cast.map((member) => member.characterId),
  ];
  return others.find((one) => one !== last) ?? last;
}
