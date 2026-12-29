import {
  type BreakdownContent,
  type BreakdownOperation,
  CAMERA_MOVE_LABELS,
  type CameraMove,
  type DraftLine,
  type DraftShot,
  linesOf,
  lineText,
  type ScriptSource,
  SHOT_DURATION_MAX_MS,
  SHOT_SIZE_LABELS,
  type ShotSize,
  seconds,
} from '@green-fruit/shared';

/**
 * 改写镜头时填的内容。只记住主人真的改过的字段，和改的时候那个字段原来是什么；没有碰过的一直
 * 跟着最新的内容走，保存时也不发，所以不会把别处刚改好的写回去。
 */

export interface ShotValues {
  action: string;
  size: ShotSize | '';
  cameraMove: CameraMove | '';
  /** 秒，按填写的样子。 */
  duration: string;
  cast: string[];
}
export type LineValues = Pick<DraftLine, 'characterId' | 'tone' | 'offscreen'>;

interface Edit<T> {
  /** 改的时候原来是什么。和现在的不同，就是别处也改过。 */
  from: T;
  to: T;
}
type Edits<V> = { [K in keyof V]?: Edit<V[K]> };
export interface ShotEdits {
  shot: Edits<ShotValues>;
  lines: Record<string, Edits<LineValues>>;
}
export const NO_EDITS: ShotEdits = { shot: {}, lines: {} };

const valuesOf = (shot: DraftShot): ShotValues => ({
  action: shot.action,
  size: shot.size ?? '',
  cameraMove: shot.cameraMove ?? '',
  duration: seconds(shot.durationMs),
  cast: shot.cast,
});
const lineValuesOf = ({ characterId, tone, offscreen }: DraftLine): LineValues => ({
  characterId,
  tone,
  offscreen,
});

/** 首尾的空白和勾选的先后不算不同。 */
const plain = (value: unknown) =>
  Array.isArray(value)
    ? [...value].sort().join()
    : typeof value === 'string'
      ? value.trim()
      : value;
const isSame = (a: unknown, b: unknown) => plain(a) === plain(b);

const shownOf = <V extends object>(live: V, edits: Edits<V>): V => {
  const shown = { ...live };
  for (const key of Object.keys(edits) as (keyof V)[]) {
    const edit = edits[key];
    if (edit) shown[key] = edit.to;
  }
  return shown;
};
/** 表单里显示的：改过的用写的，其余的用最新的。 */
export const shownShot = (shot: DraftShot, edits: ShotEdits) => shownOf(valuesOf(shot), edits.shot);
export const shownLine = (line: DraftLine, edits: ShotEdits) =>
  shownOf(lineValuesOf(line), edits.lines[line.id] ?? {});

function change<V extends object>(live: V, edits: Edits<V>, next: Partial<V>): Edits<V> {
  const changed = { ...edits };
  for (const key of Object.keys(next) as (keyof V)[]) {
    const to = next[key] as V[keyof V];
    const from = edits[key]?.from ?? live[key];
    // 和现在的一样，就算没有改过。文字要一个不差，不然刚打的空格会不见。
    const isLive = Array.isArray(to) ? isSame(to, live[key]) : to === live[key];
    if (isLive) delete changed[key];
    else changed[key] = { from, to };
  }
  return changed;
}
export const changeShot = (shot: DraftShot, edits: ShotEdits, next: Partial<ShotValues>) => ({
  ...edits,
  shot: change(valuesOf(shot), edits.shot, next),
});
export const changeLine = (line: DraftLine, edits: ShotEdits, next: Partial<LineValues>) => ({
  ...edits,
  lines: {
    ...edits.lines,
    [line.id]: change(lineValuesOf(line), edits.lines[line.id] ?? {}, next),
  },
});

/** 同一个字段两边都改了，要主人选。 */
export interface Clash {
  key: string;
  /** 例如“动作”“‘走吧。’的语气”。 */
  label: string;
  mine: string;
  /** 现在的内容。那句台词已经不在了时为 null。 */
  theirs: string | null;
  keepMine: () => ShotEdits;
  takeTheirs: () => ShotEdits;
}

const LABELS: Record<keyof ShotValues | keyof LineValues, string> = {
  action: '动作',
  size: '景别',
  cameraMove: '运镜',
  duration: '时长',
  cast: '画面里的人',
  characterId: '谁说的',
  tone: '语气',
  offscreen: '是不是画外音',
};

export function findClashes(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  edits: ShotEdits,
): Clash[] {
  const person = (id: string | null) =>
    content.characters.find((one) => one.id === id)?.name ?? '还不知道';
  const show = (key: string, value: unknown): string => {
    if (key === 'size') return SHOT_SIZE_LABELS[value as ShotSize] ?? '不指定';
    if (key === 'cameraMove') return CAMERA_MOVE_LABELS[value as CameraMove] ?? '不指定';
    if (key === 'duration') return `${value} 秒`;
    if (key === 'cast') return (value as string[]).map(person).join('、') || '没有人';
    if (key === 'characterId') return person(value as string | null);
    if (key === 'offscreen') return value ? '画外音或心声' : '不是画外音';
    return value === '' ? '空的' : String(value);
  };
  const compare = <V extends object>(
    prefix: string,
    live: V | null,
    own: Edits<V>,
    save: (next: Edits<V>) => ShotEdits,
  ): Clash[] =>
    (Object.keys(own) as (keyof V & string)[]).flatMap((key) => {
      const edit = own[key];
      if (!edit) return [];
      if (live && (isSame(live[key], edit.from) || isSame(live[key], edit.to))) return [];
      const { [key]: _, ...rest } = own;
      return [
        {
          key: `${prefix}${key}`,
          label: `${prefix}${LABELS[key as keyof typeof LABELS]}`,
          mine: show(key, edit.to),
          theirs: live && show(key, live[key]),
          keepMine: () => save(live ? { ...own, [key]: { from: live[key], to: edit.to } } : own),
          takeTheirs: () => save(rest as Edits<V>),
        },
      ];
    });
  const lines = new Map(linesOf(content).map((line) => [line.id, line]));
  return [
    ...compare('', valuesOf(shot), edits.shot, (next) => ({ ...edits, shot: next })),
    ...Object.entries(edits.lines).flatMap(([id, own]) => {
      const line = lines.get(id);
      return compare(
        line ? `“${lineText(source, line)}”的` : '已经不在的一句台词的',
        line ? lineValuesOf(line) : null,
        own,
        (next) => ({ ...edits, lines: { ...edits.lines, [id]: next } }),
      );
    }),
  ];
}

/** 秒换算成毫秒，最多一位小数。填得不对时返回 null。 */
function parseSeconds(text: string): number | null {
  if (!/^\d{1,3}(\.\d)?$/.test(text.trim())) return null;
  const value = Math.round(Number(text) * 10) * 100;
  return value >= 100 && value <= SHOT_DURATION_MAX_MS ? value : null;
}
export const isDurationValid = ({ shot }: ShotEdits) =>
  shot.duration === undefined || parseSeconds(shot.duration.to) !== null;

/** 只列出改过、而且和现在不同的，一起算一步。 */
export function toOperations(
  content: BreakdownContent,
  shot: DraftShot,
  edits: ShotEdits,
): BreakdownOperation[] {
  const { action, size, cameraMove, duration, cast } = edits.shot;
  const durationMs = duration && parseSeconds(duration.to);
  const people = new Set(content.characters.map((one) => one.id));
  const changes = {
    ...(action && !isSame(action.to, shot.action) ? { action: action.to.trim() } : {}),
    ...(size && (size.to || null) !== shot.size ? { size: size.to || null } : {}),
    ...(cameraMove && (cameraMove.to || null) !== shot.cameraMove
      ? { cameraMove: cameraMove.to || null }
      : {}),
    ...(durationMs && durationMs !== shot.durationMs ? { durationMs } : {}),
    // 勾选之后，有的角色可能已经删掉或者合并了。
    ...(cast && !isSame(cast.to, shot.cast)
      ? { cast: cast.to.filter((id) => people.has(id)) }
      : {}),
  };
  const lines = linesOf(content).flatMap((line): BreakdownOperation[] => {
    const own = edits.lines[line.id];
    if (!own) return [];
    const { characterId, tone, offscreen } = own;
    const next = {
      ...(characterId && characterId.to !== line.characterId
        ? { characterId: characterId.to }
        : {}),
      ...(tone && !isSame(tone.to, line.tone) ? { tone: tone.to.trim() } : {}),
      ...(offscreen && offscreen.to !== line.offscreen ? { offscreen: offscreen.to } : {}),
    };
    return Object.keys(next).length > 0
      ? [{ type: 'edit_line', lineId: line.id, changes: next }]
      : [];
  });
  return [
    ...(Object.keys(changes).length > 0
      ? [{ type: 'edit_shot' as const, shotId: shot.id, changes }]
      : []),
    ...lines,
  ];
}
