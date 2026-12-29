import {
  CAMERA_MOVE_LABELS,
  CAMERA_MOVES,
  type CastMember,
  type Character,
  LINE_TEXT_MAX_LENGTH,
  LINE_TONE_MAX_LENGTH,
  type Line,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_DETAIL_MAX_LENGTH,
  SHOT_SIZE_LABELS,
  SHOT_SIZES,
  SHOT_TEXT_LABELS,
  type Shot,
  type ShotTextField,
  seconds,
} from '@green-fruit/shared';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { ImageThumb } from './MediaPlayer.tsx';
import { Button, IconButton } from './ui/Button.tsx';
import { Switch, TextArea, TextField } from './ui/Field.tsx';
import { Menu, MenuItem } from './ui/Menu.tsx';
import { Select } from './ui/Select.tsx';

export interface ShotForm extends Record<ShotTextField, string> {
  durationSeconds: string;
  /** 空字符串表示没有选。 */
  size: string;
  cameraMove: string;
  cast: CastMember[];
  lines: Line[];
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
});

/** 只提交改过的字段。 */
export function toShotChanges(form: ShotForm, saved: Shot) {
  if (!/^\d{1,3}(\.\d)?$/.test(form.durationSeconds.trim())) {
    return { problem: '时长请填写秒数，例如 5' };
  }
  const next = {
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
    lines: form.lines.map((line) => ({
      ...line,
      text: line.text.trim(),
      tone: line.tone.trim(),
    })),
  };
  const changed = Object.entries(next).filter(
    ([field, value]) => JSON.stringify(value) !== JSON.stringify(saved[field as keyof Shot]),
  );
  return { changes: Object.fromEntries(changed) };
}

/** 按显示的样子列出镜头内容，用来说明别人改了什么。 */
export function describeShot(shot: Shot, characters: Character[]) {
  const nameOf = (id: string) => characters.find((one) => one.id === id)?.name ?? '未知角色';
  const texts = Object.entries(SHOT_TEXT_LABELS) as [ShotTextField, string][];
  return [
    { label: '时长', value: `${seconds(shot.durationMs)} 秒` },
    { label: '景别', value: shot.size ? SHOT_SIZE_LABELS[shot.size] : '' },
    { label: '运镜', value: shot.cameraMove ? CAMERA_MOVE_LABELS[shot.cameraMove] : '' },
    ...texts.map(([field, label]) => ({ label, value: shot[field] })),
    {
      label: '出场角色',
      value: shot.cast.map((member) => castLabel(member, characters)).join('、'),
    },
    {
      label: '台词',
      value: shot.lines
        .map(({ characterId, text, tone, offscreen }) => {
          const notes = [offscreen && '画外音', tone].filter(Boolean).join('，');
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

/** 常用的几项。 */
export function MainFields({ form, onChange }: Props) {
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
      <div className="columns three">
        <Select
          label="景别"
          value={form.size}
          options={[
            UNSET,
            ...SHOT_SIZES.map((size) => ({ value: size, label: SHOT_SIZE_LABELS[size] })),
          ]}
          onChange={(size) => onChange({ ...form, size })}
        />
        <Select
          label="运镜"
          value={form.cameraMove}
          options={[
            UNSET,
            ...CAMERA_MOVES.map((move) => ({ value: move, label: CAMERA_MOVE_LABELS[move] })),
          ]}
          onChange={(cameraMove) => onChange({ ...form, cameraMove })}
        />
        <TextField
          label="时长（秒）"
          value={form.durationSeconds}
          onChange={(durationSeconds) => onChange({ ...form, durationSeconds })}
          inputMode="decimal"
          required
        />
      </div>
    </>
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

/** 台词，一句一条，按说话的先后。 */
export function LineFields({ form, onChange, characters }: Props & { characters: Character[] }) {
  const { lines } = form;
  const setLines = (next: Line[]) => onChange({ ...form, lines: next });
  const edit = (index: number, changes: Partial<Line>) =>
    setLines(lines.map((line, at) => (at === index ? { ...line, ...changes } : line)));
  const swap = (index: number) => {
    const next = [...lines];
    next.splice(index, 2, ...lines.slice(index, index + 2).reverse());
    setLines(next);
  };
  const speaker = nextSpeaker(form) ?? characters[0]?.id;

  return (
    <fieldset className="field">
      <legend>台词</legend>
      <div className="lines">
        {lines.map((line, index) => (
          <fieldset key={line.id} className="line" aria-label={`第 ${index + 1} 句台词`}>
            <TextArea
              label="台词原文"
              value={line.text}
              // 一句台词不能换行，粘贴进来的换行当作空格。
              onChange={(text) => edit(index, { text: text.replaceAll(/[\r\n]+/g, ' ') })}
              // 台词长了会折行显示，但回车仍然是保存。
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
              maxLength={LINE_TEXT_MAX_LENGTH}
              rows={1}
              required
            />
            <div className="columns">
              <Select
                label="说话的角色"
                value={line.characterId}
                options={characters.map(({ id, name }) => ({ value: id, label: name }))}
                onChange={(characterId) => edit(index, { characterId })}
              />
              <TextField
                label="语气"
                value={line.tone}
                onChange={(tone) => edit(index, { tone })}
                maxLength={LINE_TONE_MAX_LENGTH}
                placeholder="例如：克制"
              />
            </div>
            <div className="line-footer">
              <Switch checked={line.offscreen} onChange={(offscreen) => edit(index, { offscreen })}>
                画外音（不对口型）
              </Switch>
              <div className="order-buttons">
                <IconButton
                  icon={ArrowUp}
                  size="small"
                  label={`上移第 ${index + 1} 句`}
                  disabled={index === 0}
                  onClick={() => swap(index - 1)}
                />
                <IconButton
                  icon={ArrowDown}
                  size="small"
                  label={`下移第 ${index + 1} 句`}
                  disabled={index === lines.length - 1}
                  onClick={() => swap(index)}
                />
                <IconButton
                  icon={Trash2}
                  size="small"
                  label={`删除第 ${index + 1} 句`}
                  onClick={() => setLines(lines.filter((one) => one !== line))}
                />
              </div>
            </div>
          </fieldset>
        ))}
      </div>
      {speaker ? (
        <div>
          <Button
            size="small"
            icon={Plus}
            onClick={() =>
              setLines([
                ...lines,
                {
                  id: crypto.randomUUID(),
                  characterId: speaker,
                  text: '',
                  tone: '',
                  offscreen: false,
                },
              ])
            }
          >
            加一句台词
          </Button>
        </div>
      ) : (
        <p className="hint">这部作品还没有角色，先建好角色才能写台词。</p>
      )}
    </fieldset>
  );
}
