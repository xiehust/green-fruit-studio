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
import {
  type Clash,
  change,
  type Edits,
  findClashesIn,
  isSame,
  shownOf,
  showText,
} from './edits.ts';

/** 改写镜头时填的内容，见 edits.ts。 */

export interface ShotValues {
  action: string;
  size: ShotSize | '';
  cameraMove: CameraMove | '';
  /** 秒，按填写的样子。 */
  duration: string;
  cast: string[];
}
export type LineValues = Pick<DraftLine, 'characterId' | 'tone' | 'offscreen'>;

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

/** 表单里显示的：改过的用写的，其余的用最新的。 */
export const shownShot = (shot: DraftShot, edits: ShotEdits) => shownOf(valuesOf(shot), edits.shot);
export const shownLine = (line: DraftLine, edits: ShotEdits) =>
  shownOf(lineValuesOf(line), edits.lines[line.id] ?? {});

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
): Clash<ShotEdits>[] {
  const person = (id: string | null) =>
    content.characters.find((one) => one.id === id)?.name ?? '还不知道';
  const show = (key: string, value: unknown): string => {
    if (key === 'size') return SHOT_SIZE_LABELS[value as ShotSize] ?? '不指定';
    if (key === 'cameraMove') return CAMERA_MOVE_LABELS[value as CameraMove] ?? '不指定';
    if (key === 'duration') return `${value} 秒`;
    if (key === 'cast') return (value as string[]).map(person).join('、') || '没有人';
    if (key === 'characterId') return person(value as string | null);
    if (key === 'offscreen') return value ? '画外音或心声' : '不是画外音';
    return showText(value);
  };
  const lines = new Map(linesOf(content).map((line) => [line.id, line]));
  return [
    ...findClashesIn(valuesOf(shot), edits.shot, {
      label: (key) => LABELS[key],
      show,
      save: (next) => ({ ...edits, shot: next }),
    }),
    ...Object.entries(edits.lines).flatMap(([id, own]) => {
      const line = lines.get(id);
      const owner = line ? `“${lineText(source, line)}”` : '已经不在的一句台词';
      return findClashesIn(line ? lineValuesOf(line) : null, own, {
        label: (key) => `${owner}的${LABELS[key]}`,
        show,
        save: (next) => ({ ...edits, lines: { ...edits.lines, [id]: next } }),
      });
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
