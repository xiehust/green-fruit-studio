import {
  applyOperations,
  type BreakdownContent,
  type BreakdownOperation,
  CAMERA_MOVE_LABELS,
  lineText,
  OperationError,
  SCENE_SETTING_LABELS,
  type ScriptSource,
  SHOT_SIZE_LABELS,
  seconds,
  shotsOf,
} from '@green-fruit/shared';
import { share } from './share.ts';

/** 没有存上的修改写成一句句话，主人写的字全都列出来，可以照着再改一次。 */

const quoted = (text: string) => `“${text}”`;
const listed = (numbers: readonly number[]) => `第 ${numbers.join('、')} 段`;
const joined = (parts: (string | false | undefined)[]) => parts.filter(Boolean).join('，');

function describe(
  source: ScriptSource,
  content: BreakdownContent,
  operation: BreakdownOperation,
): string {
  const shots = shotsOf(content);
  const shot = (id: string) => `镜头 ${shots.findIndex((one) => one.id === id) + 1}`;
  const scene = (id: string) => `第 ${content.scenes.findIndex((one) => one.id === id) + 1} 场`;
  const person = (id: string | null) =>
    content.characters.find((one) => one.id === id)?.name ?? '还不知道';
  const words = (id: string) => {
    const line = shots.flatMap((one) => one.lines).find((one) => one.id === id);
    return `台词${quoted(line ? lineText(source, line) : '')}`;
  };
  const partOf = (paragraph: number, start: number, end?: number) =>
    quoted((source.paragraphs[paragraph - 1] ?? '').slice(start, end).trim());

  switch (operation.type) {
    case 'edit_title':
      return `标题改成${quoted(operation.title)}`;
    case 'add_scene':
      return `加一场${operation.location && quoted(operation.location)}`;
    case 'edit_scene': {
      const { location, time, setting } = operation.changes;
      return `${scene(operation.sceneId)}：${joined([
        location !== undefined && `地点${quoted(location)}`,
        time !== undefined && `时间和光线${quoted(time)}`,
        setting !== undefined && (setting ? SCENE_SETTING_LABELS[setting] : '不指定内外景'),
      ])}`;
    }
    case 'split_scene':
      return `从${shot(operation.shotId)}起另成一场`;
    case 'merge_scene':
      return `${scene(operation.sceneId)}和下一场合并`;
    case 'move_scene':
      return `挪动${scene(operation.sceneId)}`;
    case 'remove_scene':
      return `删除${scene(operation.sceneId)}`;
    case 'rename_location':
      return `地点${quoted(operation.from)}改成${quoted(operation.to)}`;

    case 'add_shot':
      return `${scene(operation.sceneId)}里加一个镜头${
        operation.paragraphs.length > 0 ? `，放${listed(operation.paragraphs)}` : ''
      }`;
    case 'edit_shot': {
      const { action, size, cameraMove, durationMs, cast } = operation.changes;
      return `${shot(operation.shotId)}：${joined([
        action !== undefined && `动作${quoted(action)}`,
        size !== undefined && (size ? SHOT_SIZE_LABELS[size] : '不指定景别'),
        cameraMove !== undefined &&
          (cameraMove ? `运镜${CAMERA_MOVE_LABELS[cameraMove]}` : '不指定运镜'),
        durationMs !== undefined && `${seconds(durationMs)} 秒`,
        cast !== undefined && `画面里的人：${cast.map(person).join('、') || '没有人'}`,
      ])}`;
    }
    case 'split_shot':
      return `拆开${shot(operation.shotId)}，后一个从${partOf(operation.paragraph, operation.at)}开始`;
    case 'merge_shot':
      return `${shot(operation.shotId)}和下一个合并`;
    case 'move_shot':
      return `挪动${shot(operation.shotId)}`;
    case 'remove_shot':
      return `删除${shot(operation.shotId)}`;

    case 'place_paragraphs':
      return `${listed(operation.paragraphs)}放进${shot(operation.shotId)}`;
    case 'unplace_paragraph':
      return `${listed([operation.paragraph])}从${shot(operation.shotId)}里拿出来`;
    case 'skip_paragraphs':
      return `${listed(operation.paragraphs)}${operation.skipped ? '不要' : '恢复'}`;

    case 'add_line':
      return `${partOf(operation.paragraph, operation.start, operation.end)}是台词，说的人：${person(operation.characterId)}`;
    case 'edit_line': {
      const { characterId, tone, offscreen } = operation.changes;
      return `${words(operation.lineId)}：${joined([
        characterId !== undefined && `说的人：${person(characterId)}`,
        tone !== undefined && `语气${quoted(tone)}`,
        offscreen !== undefined && (offscreen ? '画外音或心声' : '不是画外音'),
      ])}`;
    }
    case 'move_line':
      return `${words(operation.lineId)}移到${shot(operation.shotId)}`;
    case 'remove_line':
      return `${words(operation.lineId)}不当台词`;

    case 'add_character':
      return `加角色${quoted(operation.name)}`;
    case 'rename_character':
      return `${quoted(person(operation.characterId))}改名为${quoted(operation.name)}`;
    case 'choose_look':
      return `给${quoted(person(operation.characterId))}换造型`;
    case 'merge_characters':
      return `${quoted(person(operation.from))}就是${quoted(person(operation.into))}`;
    case 'add_alias':
      return `${quoted(operation.alias)}是${quoted(person(operation.characterId))}的别名`;
    case 'separate_alias':
      return `${quoted(operation.alias)}和${quoted(person(operation.characterId))}不是同一个人`;
    case 'remove_character':
      return `删除角色${quoted(person(operation.characterId))}`;

    case 'edit_props':
      return `道具改成${quoted(operation.props.join('、'))}`;
    case 'dismiss':
      return '看过一处提醒，不用处理';
  }
}

/** 几个地点一起改名时，中间先换成这样的临时名字。 */
export const temporaryName = (index: number) => `\u{e000}${index}`;
const isTemporary = (name: string) => name.startsWith('\u{e000}');

/** before 是做这一步之前的内容。编号、镜头是第几个，都按那时的说。 */
export function describeStep(
  source: ScriptSource,
  before: BreakdownContent,
  operations: readonly BreakdownOperation[],
): string[] {
  let content = before;
  const realNames = new Map<string, string>();
  const sentences = operations.flatMap((operation) => {
    let shown = operation;
    if (operation.type === 'rename_location') {
      const { from, to } = operation;
      if (isTemporary(to)) realNames.set(to, from);
      else shown = { ...operation, from: realNames.get(from) ?? from };
    }
    const sentence = describe(source, content, shown);
    try {
      content = applyOperations(source, content, [operation]);
    } catch (error) {
      // 几个操作合起来才完整的，单独做一半不行。后面的仍然按原来的说。
      if (!(error instanceof OperationError)) throw error;
    }
    return shown.type === 'rename_location' && isTemporary(shown.to) ? [] : [sentence];
  });
  return [...new Set(sentences)];
}

/** 紧跟在后面的一个。没有时为 null。 */
const after = <T extends { id: string }>(items: readonly T[], id: string): T | null => {
  const index = items.findIndex((one) => one.id === id);
  return index === -1 ? null : (items[index + 1] ?? null);
};

/** 和这一步有关的东西现在是什么样。冲突之后都没有变，才能放心地再做一次。 */
function involved(content: BreakdownContent, operations: readonly BreakdownOperation[]): unknown {
  const byId = new Map<string, unknown>(
    [
      ...content.scenes,
      ...content.characters,
      ...shotsOf(content),
      ...shotsOf(content).flatMap((shot) => shot.lines),
    ].map((one) => [one.id, one]),
  );
  const ids: string[] = [];
  JSON.stringify(operations, (_key, value) => {
    if (typeof value === 'string' && byId.has(value)) ids.push(value);
    return value;
  });
  const wholes = operations.flatMap((operation): unknown[] => {
    switch (operation.type) {
      case 'edit_title':
        return [content.title];
      case 'edit_props':
        return [content.props];
      case 'rename_location':
        return [content.scenes.map((scene) => scene.location)];
      case 'skip_paragraphs':
        // 别处刚把这一段放进镜头时，再做一次会拿走。
        return [
          content.skipped,
          shotsOf(content).filter((shot) =>
            shot.paragraphs.some((one) => operation.paragraphs.includes(one)),
          ),
        ];
      // 操作里没有写“下一个”是谁。别处在中间加了一个，再做一次就会合错。
      case 'merge_shot':
        return content.scenes.map(({ shots }) => after(shots, operation.shotId));
      case 'merge_scene':
        return [after(content.scenes, operation.sceneId)];
      default:
        return [];
    }
  });
  return [ids.map((id) => [id, byId.get(id)]), wholes];
}

/**
 * 别处改过之后，这一步能不能在最新的上面照样再做一次。会新建镜头、角色或台词的不能：编号是依次分配的，
 * 别处新建的可能正好用了同一个。碰到的东西在别处变过的也不能，会盖掉那边写的。
 */
export function canRedo(
  source: ScriptSource,
  before: BreakdownContent,
  latest: BreakdownContent,
  operations: readonly BreakdownOperation[],
): boolean {
  // 内容完全一样时，share 沿用原来的对象。数据库会改变字段的先后，所以不比较文字。
  const known = involved(before, operations);
  if (share(known, involved(latest, operations)) !== known) return false;
  try {
    applyOperations(source, latest, operations);
    return applyOperations(source, before, operations).nextId === before.nextId;
  } catch (error) {
    if (!(error instanceof OperationError)) throw error;
    return false;
  }
}
