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

/** 常用的几项。 */
export function MainFields({ form, onChange }: Props) {
  return (
    <>
      <div className="columns">
        <label>
          时长（秒）
          <input
            value={form.durationSeconds}
            onChange={(event) => onChange({ ...form, durationSeconds: event.target.value })}
            inputMode="decimal"
            required
          />
        </label>
        <label>
          景别
          <select
            value={form.size}
            onChange={(event) => onChange({ ...form, size: event.target.value })}
          >
            <option value="">不指定</option>
            {SHOT_SIZES.map((size) => (
              <option key={size} value={size}>
                {SHOT_SIZE_LABELS[size]}
              </option>
            ))}
          </select>
        </label>
        <label>
          运镜
          <select
            value={form.cameraMove}
            onChange={(event) => onChange({ ...form, cameraMove: event.target.value })}
          >
            <option value="">不指定</option>
            {CAMERA_MOVES.map((move) => (
              <option key={move} value={move}>
                {CAMERA_MOVE_LABELS[move]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {SHOT_TEXT_LABELS.action}
        <textarea
          value={form.action}
          onChange={(event) => onChange({ ...form, action: event.target.value })}
          maxLength={SHOT_ACTION_MAX_LENGTH}
          rows={3}
          placeholder="这几秒里看得见的动作，例如：阿栀缓慢抬起伞沿，看向右边的陆沉"
        />
      </label>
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
          <label key={field}>
            {SHOT_TEXT_LABELS[field]}
            <input
              value={form[field]}
              onChange={(event) => onChange({ ...form, [field]: event.target.value })}
              maxLength={SHOT_DETAIL_MAX_LENGTH}
              placeholder={placeholder}
            />
          </label>
        ))}
      </div>
    </details>
  );
}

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
    <fieldset className="stack">
      <legend>出场角色</legend>
      {cast.length === 0 && <p className="muted">没有人出场，是空镜头。</p>}
      {cast.map((member) => {
        const label = castLabel(member, characters);
        return (
          <div key={member.characterId} className="actions">
            <span>{label}</span>
            <button
              type="button"
              aria-label={`移除${label}`}
              onClick={() => onChange({ ...form, cast: cast.filter((one) => one !== member) })}
            >
              移除
            </button>
          </div>
        );
      })}
      <select
        aria-label="添加出场角色"
        value=""
        onChange={(event) => {
          const added = options.find((option) => option.lookId === event.target.value);
          if (!added) return;
          const { characterId, lookId } = added;
          onChange({ ...form, cast: [...cast, { characterId, lookId }] });
        }}
      >
        <option value="">添加角色和造型…</option>
        {options.map((option) => (
          <option key={option.lookId} value={option.lookId}>
            {castLabel(option, characters)}
            {option.status === 'none' && '（还没定稿）'}
          </option>
        ))}
      </select>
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
    <fieldset className="stack">
      <legend>台词</legend>
      {lines.map((line, index) => (
        <fieldset key={line.id} className="line" aria-label={`第 ${index + 1} 句台词`}>
          <div className="columns">
            <label>
              说话的角色
              <select
                value={line.characterId}
                onChange={(event) => edit(index, { characterId: event.target.value })}
              >
                {characters.map((character) => (
                  <option key={character.id} value={character.id}>
                    {character.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              语气
              <input
                value={line.tone}
                onChange={(event) => edit(index, { tone: event.target.value })}
                maxLength={LINE_TONE_MAX_LENGTH}
                placeholder="例如：克制，压低声音"
              />
            </label>
          </div>
          <label>
            台词原文
            <input
              value={line.text}
              onChange={(event) => edit(index, { text: event.target.value })}
              maxLength={LINE_TEXT_MAX_LENGTH}
              required
            />
          </label>
          <div className="actions">
            <label className="choice">
              <input
                type="checkbox"
                checked={line.offscreen}
                onChange={(event) => edit(index, { offscreen: event.target.checked })}
              />
              画外音（不对口型）
            </label>
            <button type="button" disabled={index === 0} onClick={() => swap(index - 1)}>
              上移
            </button>
            <button type="button" disabled={index === lines.length - 1} onClick={() => swap(index)}>
              下移
            </button>
            <button type="button" onClick={() => setLines(lines.filter((one) => one !== line))}>
              删除
            </button>
          </div>
        </fieldset>
      ))}
      {speaker ? (
        <div>
          <button
            type="button"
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
          </button>
        </div>
      ) : (
        <p className="muted">这部作品还没有角色，先建好角色才能写台词。</p>
      )}
    </fieldset>
  );
}
