import {
  type AddedChange,
  CAMERA_MOVE_LABELS,
  CAMERA_MOVES,
  type CharacterRef,
  type KnownSettings,
  labelBefore,
  type OwnShot,
  type OwnShots,
  type Rescript,
  readSource,
  SCENE_TIME_MAX_LENGTH,
  SETTING_NAME_MAX_LENGTH,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_SIZE_LABELS,
  SHOT_SIZES,
  seconds,
  wholeSpeech,
} from '@green-fruit/shared';
import { Merge, MessageSquareQuote, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '../ui/Button.tsx';
import { Checkbox, TextArea, TextField } from '../ui/Field.tsx';
import { Select } from '../ui/Select.tsx';
import { withoutEmpty } from './decisions.ts';
import { OwnLines } from './OwnLines.tsx';
import { describePlace, nameShots } from './words.ts';

type Group = OwnShots['groups'][number];

const emptyShot = (paragraphs: number[] = [], action = ''): OwnShot => ({
  paragraphs,
  durationMs: 4000,
  size: null,
  cameraMove: null,
  action,
  cast: [],
  lines: [],
  isRewritten: false,
});

/** 把新加的几段做成镜头：放在哪里、分成几个、每个写什么。 */
export function OwnShotsForm({
  change,
  rescript,
  value,
  onChange,
}: {
  change: AddedChange;
  rescript: Rescript;
  value: OwnShots;
  onChange: (value: OwnShots) => void;
}) {
  const { groups, skipped, place } = value;
  const { known, next } = rescript;
  const setGroups = (all: Group[], rest: Partial<OwnShots> = {}) =>
    onChange({ ...value, groups: withoutEmpty(all, change.joins.length > 0), ...rest });
  const updateGroup = (index: number, part: Partial<Group>) =>
    setGroups(groups.map((group, at) => (at === index ? { ...group, ...part } : group)));
  const textOf = (paragraph: number) => next.paragraphs[paragraph - 1]?.trim() ?? '';

  /** 拿掉一个镜头。它的段落算不用拍，下面能再做成镜头。 */
  function remove(group: number, shot: number) {
    const gone = groups[group]?.shots[shot];
    const all = groups.map((one, at) =>
      at === group ? { ...one, shots: one.shots.filter((_, index) => index !== shot) } : one,
    );
    const kept = new Set(all.flatMap((one) => one.shots.flatMap((item) => item.paragraphs)));
    const dropped = gone?.paragraphs.filter((one) => !kept.has(one)) ?? [];
    setGroups(all, { skipped: [...new Set([...skipped, ...dropped])].sort((a, b) => a - b) });
  }
  function merge(group: number, shot: number) {
    const shots = groups[group]?.shots ?? [];
    const [before, own] = [shots[shot - 1], shots[shot]];
    if (!before || !own) return;
    updateGroup(group, {
      shots: shots.flatMap((one, index) =>
        index === shot ? [] : index === shot - 1 ? [join(before, own)] : [one],
      ),
    });
  }
  function restore(paragraph: number) {
    const shot = emptyShot([paragraph], textOf(paragraph).slice(0, SHOT_ACTION_MAX_LENGTH));
    const last = groups.at(-1);
    const all: Group[] = last
      ? [...groups.slice(0, -1), { ...last, shots: [...last.shots, shot] }]
      : [{ scene: place ? null : { location: '', time: '' }, shots: [shot] }];
    setGroups(all, { skipped: skipped.filter((one) => one !== paragraph) });
  }

  const joined = rescript.shots.filter((shot) => change.joins.includes(shot.id));
  let number = 0;
  return (
    <div className="rescript-new">
      {groups.some((group) => group.scene === null) && (
        <PlaceSelect rescript={rescript} change={change} value={value} onChange={onChange} />
      )}
      {groups.map((group, at) => (
        <section
          // biome-ignore lint/suspicious/noArrayIndexKey: 新的场和镜头还没有编号
          key={at}
          className="rescript-group"
          aria-label={group.scene ? `新的一场 ${group.scene.location}` : '接在原来的场里'}
        >
          {group.shots.length > 0 && (
            <Checkbox
              checked={group.scene !== null}
              onChange={(isNew) =>
                updateGroup(at, {
                  scene: isNew || place === null ? { location: '', time: '' } : null,
                })
              }
            >
              从这里起是新的一场
            </Checkbox>
          )}
          {group.scene && (
            <div className="rescript-line-head">
              <TextField
                label="地点"
                value={group.scene.location}
                onChange={(location) =>
                  updateGroup(at, { scene: { location, time: group.scene?.time ?? '' } })
                }
                maxLength={SETTING_NAME_MAX_LENGTH}
                hint={
                  known.locations.some((one) => one.name === group.scene?.location.trim())
                    ? '用已有的地点'
                    : '会新建这个地点'
                }
              />
              <TextField
                label="时间和光线"
                value={group.scene.time}
                onChange={(time) =>
                  updateGroup(at, { scene: { location: group.scene?.location ?? '', time } })
                }
                maxLength={SCENE_TIME_MAX_LENGTH}
              />
            </div>
          )}
          {group.shots.map((shot, index) => {
            number += 1;
            return (
              <NewShot
                // biome-ignore lint/suspicious/noArrayIndexKey: 新的场和镜头还没有编号
                key={index}
                number={number}
                shot={shot}
                known={known}
                speech={findSpeech(shot, next.paragraphs)}
                onChange={(part) =>
                  updateGroup(at, {
                    shots: group.shots.map((one, i) => (i === index ? { ...one, ...part } : one)),
                  })
                }
                onMerge={index > 0 ? () => merge(at, index) : null}
                onRemove={() => remove(at, index)}
              />
            );
          })}
        </section>
      ))}
      {joined.length > 0 && (
        <p className="muted">
          {nameShots(joined)}
          {groups.some((group) => group.scene !== null)
            ? '接在最后，跟着进这新的一场'
            : '留在原来的场里'}
        </p>
      )}
      {skipped.length > 0 && (
        <ul className="rescript-skipped" aria-label="不用拍的段落">
          {skipped.map((paragraph) => (
            <li key={paragraph}>
              <span>
                第 {paragraph} 段不用拍：“{textOf(paragraph)}”
              </span>
              <Button size="small" variant="quiet" onClick={() => restore(paragraph)}>
                做成镜头
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        size="small"
        variant="quiet"
        icon={Plus}
        onClick={() => {
          const last = groups.at(-1);
          setGroups(
            last
              ? [...groups.slice(0, -1), { ...last, shots: [...last.shots, emptyShot()] }]
              : [{ scene: place ? null : { location: '', time: '' }, shots: [emptyShot()] }],
          );
        }}
      >
        再加一个镜头
      </Button>
    </div>
  );
}

/** 有冒号、又还没有当成台词的一段。是不是台词由主人说，不猜。 */
function findSpeech(shot: OwnShot, paragraphs: readonly string[]) {
  for (const number of shot.paragraphs) {
    const text = paragraphs[number - 1] ?? '';
    const [shape] = readSource([text]).shapes;
    const [colon] = shape?.colons ?? [];
    const span = shape && colon !== undefined ? wholeSpeech(text, shape) : null;
    if (!span || !shot.action.includes(text.trim())) continue;
    return {
      whole: text.trim(),
      speaker: labelBefore(text, 0, colon ?? 0)?.label ?? '',
      words: text.slice(span.start, span.end),
    };
  }
  return null;
}
type Speech = ReturnType<typeof findSpeech>;

const connect = (a: string, b: string) =>
  [a, b].filter(Boolean).join(/[。！？!?…]$/.test(a) ? '' : '；');
const keyOf = (ref: CharacterRef) => ('id' in ref ? ref.id : `name:${ref.name}`);

/** 合并之后的时长是两个加起来，由主人再改。 */
function join(a: OwnShot, b: OwnShot): OwnShot {
  const cast = new Map([...a.cast, ...b.cast].map((one) => [keyOf(one), one]));
  return {
    ...a,
    paragraphs: [...new Set([...a.paragraphs, ...b.paragraphs])].sort((x, y) => x - y),
    durationMs: a.durationMs + b.durationMs,
    action: connect(a.action, b.action),
    cast: [...cast.values()],
    lines: [...a.lines, ...b.lines],
    isRewritten: a.isRewritten || b.isRewritten,
  };
}

function PlaceSelect({
  rescript,
  value,
  onChange,
}: {
  rescript: Rescript;
  change: AddedChange;
  value: OwnShots;
  onChange: (value: OwnShots) => void;
}) {
  const { scenes, shots } = rescript;
  const places = scenes.flatMap(({ id: sceneId }) => [
    { sceneId, after: null },
    ...shots.filter((shot) => shot.sceneId === sceneId).map(({ id }) => ({ sceneId, after: id })),
  ]);
  const toKey = (place: OwnShots['place']) => `${place?.sceneId}:${place?.after ?? ''}`;
  return (
    <Select
      label="放在哪里"
      value={toKey(value.place)}
      options={places.map((place) => ({
        value: toKey(place),
        label: describePlace(rescript, place),
      }))}
      onChange={(key) =>
        onChange({ ...value, place: places.find((place) => toKey(place) === key) ?? value.place })
      }
    />
  );
}

function NewShot({
  number,
  shot,
  known,
  speech,
  onChange,
  onMerge,
  onRemove,
}: {
  number: number;
  shot: OwnShot;
  known: KnownSettings;
  speech: Speech;
  onChange: (part: Partial<OwnShot>) => void;
  onMerge: (() => void) | null;
  onRemove: () => void;
}) {
  // 新角色也要能选，它们只在这个镜头里写过。
  const named = [...shot.cast, ...shot.lines.map((line) => line.character)].filter(
    (one) => 'name' in one && one.name.trim() !== '',
  );
  const people = new Map<string, { ref: CharacterRef; name: string }>([
    ...known.characters
      .filter((one) => !one.disabled)
      .map(({ id, name }) => [id, { ref: { id }, name }] as const),
    ...named.map((ref) => [keyOf(ref), { ref, name: 'name' in ref ? ref.name : '' }] as const),
  ]);
  function speak({ whole, speaker, words }: NonNullable<Speech>) {
    const found = known.characters.find((one) => [one.name, ...one.aliases].includes(speaker));
    const character: CharacterRef = found ? { id: found.id } : { name: speaker };
    onChange({
      action: shot.action.replace(whole, '').trim(),
      lines: [...shot.lines, { character, text: words, tone: '', offscreen: false }],
      cast: isInCast(keyOf(character)) ? shot.cast : [...shot.cast, character],
    });
  }
  const isInCast = (key: string) => shot.cast.some((one) => keyOf(one) === key);
  const from = shot.paragraphs.length > 0 ? `，来自第 ${shot.paragraphs.join('、')} 段` : '';
  return (
    <fieldset className="rescript-shot">
      <legend>
        新镜头 {number}
        <span className="muted">{from}</span>
      </legend>
      <TextArea
        label="动作"
        value={shot.action}
        onChange={(action) => onChange({ action, isRewritten: true })}
        maxLength={SHOT_ACTION_MAX_LENGTH}
      />
      {speech && (
        <Button size="small" icon={MessageSquareQuote} onClick={() => speak(speech)}>
          冒号后面是台词
        </Button>
      )}
      <div className="rescript-shot-row">
        <Select
          label="景别"
          value={shot.size ?? ''}
          options={[
            { value: '', label: '不指定' },
            ...SHOT_SIZES.map((size) => ({ value: size, label: SHOT_SIZE_LABELS[size] })),
          ]}
          onChange={(size) => onChange({ size: size || null })}
        />
        <Select
          label="运镜"
          value={shot.cameraMove ?? ''}
          options={[
            { value: '', label: '不指定' },
            ...CAMERA_MOVES.map((move) => ({ value: move, label: CAMERA_MOVE_LABELS[move] })),
          ]}
          onChange={(move) => onChange({ cameraMove: move || null })}
        />
        <DurationField
          value={shot.durationMs}
          onChange={(durationMs) => onChange({ durationMs })}
        />
      </div>
      {people.size > 0 && (
        <fieldset className="field">
          <legend>画面里的人</legend>
          <div className="rescript-cast">
            {[...people].map(([key, { ref, name }]) => (
              <Checkbox
                key={key}
                checked={isInCast(key)}
                onChange={(checked) =>
                  onChange({
                    cast: checked
                      ? [...shot.cast, ref]
                      : shot.cast.filter((one) => keyOf(one) !== key),
                  })
                }
              >
                {name}
              </Checkbox>
            ))}
          </div>
        </fieldset>
      )}
      <OwnLines
        lines={shot.lines}
        known={known}
        emptyNote="没有台词"
        onChange={(lines) => onChange({ lines })}
      />
      <div className="actions">
        {onMerge && (
          <Button size="small" icon={Merge} onClick={onMerge}>
            和上一个合并
          </Button>
        )}
        <IconButton size="small" icon={Trash2} label={`去掉新镜头 ${number}`} onClick={onRemove} />
      </div>
    </fieldset>
  );
}

/** 输入框里先留着写到一半的字。写得不对时时长是 NaN，确认前会说。 */
function DurationField({ value, onChange }: { value: number; onChange: (ms: number) => void }) {
  const [text, setText] = useState(() => (Number.isFinite(value) ? seconds(value) : ''));
  const [shown, setShown] = useState(value);
  // 合并镜头时时长从外面变了。
  if (!Object.is(shown, value)) {
    setShown(value);
    if (Number.isFinite(value) && Math.round(Number(text) * 1000) !== value) {
      setText(seconds(value));
    }
  }
  const isValid = /^\d+(\.\d)?$/.test(text.trim()) && Number(text) > 0;
  return (
    <TextField
      label="时长（秒）"
      value={text}
      inputMode="decimal"
      aria-invalid={!isValid}
      onChange={(next) => {
        setText(next);
        const isNumber = /^\d+(\.\d)?$/.test(next.trim());
        onChange(isNumber ? Math.round(Number(next) * 1000) : Number.NaN);
      }}
    />
  );
}
