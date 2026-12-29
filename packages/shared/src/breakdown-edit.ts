import {
  type BreakdownContent,
  type BreakdownOperation,
  comparePlaces,
  DRAFT_CHARACTERS_MAX,
  DRAFT_DISMISSED_MAX,
  DRAFT_SCENES_MAX,
  DRAFT_SHOTS_MAX,
  DRAFT_WRITTEN_MAX,
  type DraftCharacter,
  type DraftLine,
  type DraftScene,
  type DraftShot,
  findByName,
  findWritten,
  linesOf,
  lineText,
  mentionedIn,
  namesOf,
  shotsOf,
  suggestDurationMs,
  writtenNamesOf,
} from './breakdown.ts';
import {
  nameFinder,
  narrationOf,
  type ScriptSource,
  type Span,
  type SpeechSpan,
  trimSpan,
} from './script.ts';
import { ALIAS_SEPARATORS, ALIASES_MAX, isSingleCharacter } from './settings.ts';
import {
  LINE_TEXT_MAX_LENGTH,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_CAST_MAX,
  SHOT_DURATION_MAX_MS,
  SHOT_LINES_MAX,
} from './shots.ts';

/** 这个操作做不了。message 可以直接显示。 */
export class OperationError extends Error {}

/** 依次执行全部操作，返回新的内容，不改动原来的。有一个做不了就全部不做。 */
export function applyOperations(
  source: ScriptSource,
  content: BreakdownContent,
  operations: readonly BreakdownOperation[],
): BreakdownContent {
  const next = structuredClone(content);
  for (const operation of operations) apply(source, next, operation);
  const [problem] = findDamage(source, next);
  if (problem) throw new OperationError(problem);
  return next;
}

export const newId = (content: BreakdownContent, kind: 'scene' | 'shot' | 'line' | 'character') => {
  content.nextId += 1;
  return `${kind}${content.nextId - 1}`;
};

function apply(source: ScriptSource, content: BreakdownContent, operation: BreakdownOperation) {
  const { scenes } = content;
  switch (operation.type) {
    case 'edit_title':
      content.title = operation.title;
      return;

    case 'add_scene': {
      const { location } = operation;
      const scene = { id: newId(content, 'scene'), location, time: '', setting: null, shots: [] };
      insertAfter(scenes, operation.after, scene, '场');
      return;
    }
    case 'edit_scene':
      Object.assign(findScene(content, operation.sceneId), defined(operation.changes));
      return;
    case 'split_scene': {
      const { scene, index } = findShot(content, operation.shotId);
      if (index === 0) throw new OperationError('这已经是这一场的第一个镜头');
      const rest = { ...scene, id: newId(content, 'scene'), shots: scene.shots.splice(index) };
      scenes.splice(scenes.indexOf(scene) + 1, 0, rest);
      return;
    }
    case 'merge_scene': {
      const scene = findScene(content, operation.sceneId);
      const [next] = scenes.splice(scenes.indexOf(scene) + 1, 1);
      if (!next) throw new OperationError('后面没有别的场了');
      scene.shots.push(...next.shots);
      return;
    }
    case 'move_scene':
      move(scenes, findScene(content, operation.sceneId), operation.after, '场');
      return;
    case 'remove_scene':
      scenes.splice(scenes.indexOf(findScene(content, operation.sceneId)), 1);
      return;
    case 'rename_location':
      for (const scene of scenes) {
        if (scene.location === operation.from) scene.location = operation.to;
      }
      return;

    case 'add_shot': {
      const scene = findScene(content, operation.sceneId);
      const shot = emptyShot(newId(content, 'shot'));
      insertAfter(scene.shots, operation.after, shot, '镜头');
      if (operation.paragraphs.length === 0) return;
      placeParagraphs(source, content, shot, operation.paragraphs);
      addMentioned(source, content, shot);
      if (shot.action === '') shot.action = speakingAction(content, shot);
      shot.durationMs = suggestDurationMs(source, shot);
      return;
    }
    case 'edit_shot': {
      const changes = defined(operation.changes);
      if (changes.cast) changes.cast = [...new Set(changes.cast)];
      Object.assign(findShot(content, operation.shotId).shot, changes);
      return;
    }
    case 'split_shot':
      splitShot(source, content, operation);
      return;
    case 'merge_shot': {
      const { scene, shot, index } = findShot(content, operation.shotId);
      const [next] = scene.shots.splice(index + 1, 1);
      if (!next) throw new OperationError('这一场里后面没有别的镜头了');
      shot.durationMs = Math.min(SHOT_DURATION_MAX_MS, shot.durationMs + next.durationMs);
      if (shot.action !== next.action) shot.action = connect(shot.action, next.action);
      if (shot.action.length > SHOT_ACTION_MAX_LENGTH) {
        throw new OperationError('两个镜头的动作加起来太长，不能合并');
      }
      shot.size ??= next.size;
      shot.cameraMove ??= next.cameraMove;
      shot.paragraphs = union(shot.paragraphs, next.paragraphs);
      shot.lines.push(...next.lines);
      shot.lines.sort(comparePlaces);
      shot.cast = [...new Set([...shot.cast, ...next.cast])];
      return;
    }
    case 'move_shot': {
      const { scene, shot } = findShot(content, operation.shotId);
      const target = findScene(content, operation.sceneId);
      scene.shots.splice(scene.shots.indexOf(shot), 1);
      insertAfter(target.shots, operation.after, shot, '镜头');
      return;
    }
    case 'remove_shot': {
      const { scene, index } = findShot(content, operation.shotId);
      scene.shots.splice(index, 1);
      return;
    }

    case 'place_paragraphs': {
      const { shot } = findShot(content, operation.shotId);
      placeParagraphs(source, content, shot, operation.paragraphs);
      addMentioned(source, content, shot);
      // 内容多了，时长也要够。主人定得更长时不改短。
      shot.durationMs = Math.max(shot.durationMs, suggestDurationMs(source, shot));
      return;
    }
    case 'unplace_paragraph': {
      const { shot } = findShot(content, operation.shotId);
      if (!shot.paragraphs.includes(operation.paragraph)) {
        throw new OperationError('这个镜头里没有这一段');
      }
      unplace(shot, operation.paragraph);
      return;
    }
    case 'skip_paragraphs': {
      requireParagraphs(source, operation.paragraphs);
      const rest = content.skipped.filter((one) => !operation.paragraphs.includes(one));
      content.skipped = operation.skipped ? union(rest, operation.paragraphs) : rest;
      if (!operation.skipped) return;
      for (const shot of shotsOf(content)) {
        for (const paragraph of operation.paragraphs) unplace(shot, paragraph);
      }
      return;
    }

    case 'add_line': {
      const { shotId, paragraph, start, end, characterId } = operation;
      requireParagraphs(source, [paragraph]);
      const text = source.paragraphs[paragraph - 1] ?? '';
      requireBoundary(text, start);
      requireBoundary(text, end);
      const span = start < end ? trimSpan(text, { start, end }) : null;
      if (!span) throw new OperationError('没有选中文字');
      if (findOverlap(content, { paragraph, ...span })) {
        throw new OperationError('这几个字已经是别的台词了');
      }
      const spoken = spokenAt(source, paragraph, span);
      const { shot } = findShot(content, shotId);
      content.skipped = content.skipped.filter((one) => one !== paragraph);
      addLine(content, shot, {
        paragraph,
        ...span,
        characterId: characterId ?? (spoken ? speakerOf(content, spoken) : null),
        tone: spoken?.tone ?? '',
        offscreen: spoken?.offscreen ?? false,
      });
      return;
    }
    case 'edit_line':
      Object.assign(findLine(content, operation.lineId).line, defined(operation.changes));
      return;
    case 'move_line': {
      const { shot, line } = findLine(content, operation.lineId);
      const target = findShot(content, operation.shotId).shot;
      if (target === shot) return;
      shot.lines.splice(shot.lines.indexOf(line), 1);
      // 这一段的内容都搬走了，就不再算在原来的镜头里。
      const isLeft = shot.lines.some((one) => one.paragraph === line.paragraph);
      const isAllSpeech = source.infos[line.paragraph - 1]?.kind === 'dialogue';
      if (!isLeft && isAllSpeech) unplace(shot, line.paragraph);
      target.paragraphs = union(target.paragraphs, [line.paragraph]);
      target.lines.push(line);
      target.lines.sort(comparePlaces);
      return;
    }
    case 'remove_line': {
      const { shot, line } = findLine(content, operation.lineId);
      shot.lines.splice(shot.lines.indexOf(line), 1);
      return;
    }

    case 'add_character': {
      const { id } = addCharacter(content, operation.name);
      // 原文写到他的镜头，他多半在画面里。
      for (const shot of shotsOf(content)) {
        const isThere = mentionedIn(content, source, shot).has(operation.name);
        if (isThere && shot.cast.length < SHOT_CAST_MAX) shot.cast.push(id);
      }
      return;
    }
    case 'rename_character': {
      const character = findCharacter(content, operation.characterId);
      const { name } = operation;
      if (name === character.name) return;
      const taken = findByName(content, name);
      if (taken && taken !== character) throw taken_(name);
      const before = character.name;
      const all = content.characters.flatMap(namesOf);
      for (const shot of shotsOf(content)) {
        shot.action = replaceName(shot.action, before, name, all);
        if (shot.action.length > SHOT_ACTION_MAX_LENGTH) {
          throw new OperationError('改名之后，有镜头的动作太长了');
        }
      }
      character.name = name;
      character.aliases = character.aliases.filter((alias) => alias.name !== name);
      // 原文没有变，仍然写着旧称呼。
      const isWritten = source.paragraphs.some((text) => text.includes(before));
      character.written = [...new Set([...character.written, ...(isWritten ? [before] : [])])]
        .filter((one) => one !== name)
        .slice(0, DRAFT_WRITTEN_MAX);
      // 是主人起的名字，原文里没有也不用再问。
      dismiss(content, nameKey(name));
      return;
    }
    case 'choose_look':
      findCharacter(content, operation.characterId).lookId = operation.lookId;
      return;
    case 'merge_characters': {
      const from = findCharacter(content, operation.from);
      const into = findCharacter(content, operation.into);
      if (from === into) throw new OperationError('不能和自己合并');
      for (const name of namesOf(from)) addAlias(into, name);
      into.lookId ??= from.lookId;
      into.written = [...new Set([...into.written, ...from.written])].slice(0, DRAFT_WRITTEN_MAX);
      replaceCharacter(content, from.id, into.id);
      return;
    }
    case 'add_alias': {
      const character = findCharacter(content, operation.characterId);
      const taken = findByName(content, operation.alias);
      if (taken && taken !== character) throw taken_(operation.alias);
      if (operation.alias !== character.name) addAlias(character, operation.alias);
      return;
    }
    case 'separate_alias':
      separateAlias(source, content, operation);
      return;
    case 'remove_character':
      replaceCharacter(content, findCharacter(content, operation.characterId).id, null);
      return;

    case 'edit_props':
      content.props = [...new Set(operation.props)];
      return;
    case 'dismiss':
      dismiss(content, operation.key);
      return;
  }
}

const OPERATION_LABELS: Record<BreakdownOperation['type'], string> = {
  edit_title: '改标题',
  add_scene: '加一场',
  edit_scene: '改场的内容',
  split_scene: '拆成两场',
  merge_scene: '合并两场',
  move_scene: '移动一场',
  remove_scene: '删除一场',
  rename_location: '改地点名称',
  add_shot: '加镜头',
  edit_shot: '改镜头',
  split_shot: '拆开镜头',
  merge_shot: '合并镜头',
  move_shot: '移动镜头',
  remove_shot: '删除镜头',
  place_paragraphs: '把原文放进镜头',
  unplace_paragraph: '从镜头里拿出原文',
  skip_paragraphs: '标出不要的原文',
  add_line: '加台词',
  edit_line: '改台词的说话人或语气',
  move_line: '移动台词',
  remove_line: '去掉台词',
  add_character: '加角色',
  rename_character: '改角色的称呼',
  choose_look: '选造型',
  merge_characters: '合并两个角色',
  add_alias: '记成别名',
  separate_alias: '分成两个角色',
  remove_character: '删除角色',
  edit_props: '改道具',
  dismiss: '看过，不用处理',
};

/** 历史里显示的一句话。 */
export function describeOperations(operations: readonly BreakdownOperation[]): string {
  const labels = [...new Set(operations.map(({ type }) => OPERATION_LABELS[type]))];
  return labels.length > 3 ? `${labels.slice(0, 3).join('、')}等` : labels.join('、');
}

/** 问题的编号里带着名字，所以改过名字之后会重新检查。 */
export const nameKey = (name: string) => `name:${name}`;

function dismiss(content: BreakdownContent, key: string) {
  if (!content.dismissed.includes(key)) content.dismissed.push(key);
}

/** 不是同一个人。按名字记，所以重新建了角色也不会再问。 */
export const differentKey = (a: string, b: string) => `different:${[a, b].sort().join(':')}`;

export const emptyShot = (id: string): DraftShot => ({
  id,
  durationMs: suggestDurationMs({ paragraphs: [], infos: [] }, { lines: [], action: '' }),
  size: null,
  cameraMove: null,
  action: '',
  paragraphs: [],
  lines: [],
  cast: [],
});

const union = <T extends string | number>(a: readonly T[], b: readonly T[]): T[] =>
  [...new Set([...a, ...b])].sort((one, other) => (one < other ? -1 : one > other ? 1 : 0));

/** 没有传的字段是 undefined，不能把原来的值盖掉。 */
const defined = <T extends object>(changes: T) =>
  Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

// ---- 查找 ----

const gone = (what: string) => new OperationError(`${what}已经不在了，请刷新`);
const taken_ = (name: string) =>
  new OperationError(`“${name}”已经是别的角色的称呼或别名了。如果是同一个人，请合并`);

function findScene(content: BreakdownContent, id: string): DraftScene {
  const scene = content.scenes.find((one) => one.id === id);
  if (!scene) throw gone('这一场');
  return scene;
}
function findShot(content: BreakdownContent, id: string) {
  for (const scene of content.scenes) {
    const index = scene.shots.findIndex((shot) => shot.id === id);
    const shot = scene.shots[index];
    if (shot) return { scene, shot, index };
  }
  throw gone('这个镜头');
}
function findLine(content: BreakdownContent, id: string) {
  for (const shot of shotsOf(content)) {
    const line = shot.lines.find((one) => one.id === id);
    if (line) return { shot, line };
  }
  throw gone('这句台词');
}
function findCharacter(content: BreakdownContent, id: string): DraftCharacter {
  const character = content.characters.find((one) => one.id === id);
  if (!character) throw gone('这个角色');
  return character;
}

function insertAfter<T extends { id: string }>(
  list: T[],
  after: string | null,
  item: T,
  what: string,
) {
  const index = after === null ? 0 : list.findIndex((one) => one.id === after) + 1;
  if (after !== null && index === 0) throw gone(`前面的${what}`);
  list.splice(index, 0, item);
}
function move<T extends { id: string }>(list: T[], item: T, after: string | null, what: string) {
  if (after === item.id) return;
  list.splice(list.indexOf(item), 1);
  insertAfter(list, after, item, what);
}

function requireParagraphs(source: ScriptSource, numbers: readonly number[]) {
  if (numbers.some((number) => source.paragraphs[number - 1] === undefined)) {
    throw new OperationError('原文里没有这一段');
  }
}
/** 不能切在一个字符的中间，例如表情符号由两个单位组成。 */
export const isBoundary = (text: string, at: number) =>
  Number.isInteger(at) &&
  at >= 0 &&
  at <= text.length &&
  !(/[\udc00-\udfff]/.test(text[at] ?? '') && /[\ud800-\udbff]/.test(text[at - 1] ?? ''));

function requireBoundary(text: string, at: number) {
  if (!isBoundary(text, at)) throw new OperationError('原文里没有这个位置');
}

// ---- 原文和台词 ----

export const findOverlap = (content: BreakdownContent, span: Span & { paragraph: number }) =>
  linesOf(content).find(
    (line) => line.paragraph === span.paragraph && line.start < span.end && span.start < line.end,
  );

/** 还没有放进任何镜头的台词。已经放了一部分的，只返回剩下的部分。 */
export function unplacedSpeech(source: ScriptSource, content: BreakdownContent, number: number) {
  const text = source.paragraphs[number - 1] ?? '';
  const placed = linesOf(content)
    .filter((line) => line.paragraph === number)
    .sort(comparePlaces);
  return (source.infos[number - 1]?.speech ?? []).flatMap((speech) => {
    const left: SpeechSpan[] = [];
    let { start } = speech;
    const inside = placed.filter((line) => line.start < speech.end && speech.start < line.end);
    for (const line of [...inside, { start: speech.end, end: speech.end }]) {
      const gap =
        start < line.start
          ? trimSpan(text, { start, end: Math.min(line.start, speech.end) })
          : null;
      if (gap && /[\p{L}\p{N}]/u.test(text.slice(gap.start, gap.end)))
        left.push({ ...speech, ...gap });
      start = Math.max(start, line.end);
    }
    return left;
  });
}

function placeParagraphs(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  numbers: readonly number[],
) {
  requireParagraphs(source, numbers);
  content.skipped = content.skipped.filter((one) => !numbers.includes(one));
  shot.paragraphs = union(shot.paragraphs, numbers);
  for (const paragraph of shot.paragraphs.filter((one) => numbers.includes(one))) {
    // 叙述接在动作后面，否则放进来的内容不会出现在画面里。
    const narration = narrationOf(source, paragraph);
    if (narration && !shot.action.includes(narration)) {
      shot.action = joinAction(shot.action, narration);
    }
    const text = source.paragraphs[paragraph - 1] ?? '';
    for (const speech of unplacedSpeech(source, content, paragraph)) {
      const characterId = speakerOf(content, speech);
      for (const span of splitLongSpan(text, speech)) {
        const { tone, offscreen } = speech;
        addLine(content, shot, { paragraph, ...span, characterId, tone, offscreen });
      }
    }
  }
}

/** 前一段已经是完整的一句时直接接上，否则用分号隔开。 */
const connect = (action: string, added: string): string =>
  [action.replace(/[，,；;]$/, ''), added]
    .filter(Boolean)
    .join(/[。！？!?…][”"』」）)]*$/.test(action) ? '' : '；');

function joinAction(action: string, added: string): string {
  const joined = connect(action, added);
  if (joined.length > SHOT_ACTION_MAX_LENGTH) {
    throw new OperationError('加进去之后，这个镜头的动作太长了，请单独做一个镜头');
  }
  return joined.toWellFormed();
}

/** 只有台词的镜头，动作写谁在说话。 */
function speakingAction(content: BreakdownContent, shot: DraftShot): string {
  const visible = shot.lines.filter((line) => !line.offscreen).map((line) => line.characterId);
  const names = content.characters.filter(({ id }) => visible.includes(id)).map(({ name }) => name);
  return names.length > 0 ? `${names.join('和')}说话` : '';
}

/** 太长的台词在标点处分成几句，因为一句有长度上限。合起来还是原来的文字。 */
export function splitLongSpan(text: string, span: Span): Span[] {
  const pieces: Span[] = [];
  let { start } = span;
  while (span.end - start > LINE_TEXT_MAX_LENGTH) {
    const words = text.slice(start, start + LINE_TEXT_MAX_LENGTH);
    const stop = words.search(/[，。！？；、…—,.!?;～~][^，。！？；、…—,.!?;～~]*$/) + 1;
    let end = start + (stop > 1 ? stop : LINE_TEXT_MAX_LENGTH);
    if (!isBoundary(text, end)) end -= 1;
    const piece = trimSpan(text, { start, end });
    if (piece) pieces.push(piece);
    start = end;
  }
  const rest = trimSpan(text, { start, end: span.end });
  return rest ? [...pieces, rest] : pieces;
}

export function addLine(content: BreakdownContent, shot: DraftShot, line: Omit<DraftLine, 'id'>) {
  shot.paragraphs = union(shot.paragraphs, [line.paragraph]);
  shot.lines.push({ id: newId(content, 'line'), ...line });
  shot.lines.sort(comparePlaces);
}

/** 原文的这几个字，按格式是谁说的哪一句。 */
export const spokenAt = ({ infos }: ScriptSource, paragraph: number, span: Span) => {
  const info = infos[paragraph - 1];
  return [...(info?.speech ?? []), ...(info?.maybe ?? [])].find(
    (one) => one.start < span.end && span.start < one.end,
  );
};

/** 按格式写明的说话的人。还不在角色里、又有把握时就加上；没有把握时由主人选。 */
function speakerOf(content: BreakdownContent, { speaker, label, sure }: SpeechSpan): string | null {
  if (!speaker) return null;
  const known = findWritten(content, speaker) ?? findByLabel(content, label);
  return known?.id ?? (sure || label === speaker ? addCharacter(content, speaker).id : null);
}

/** “林晚看着顾北辰”是林晚。名字长的优先。 */
export function findByLabel(content: BreakdownContent, label: string) {
  const matches = content.characters.flatMap((character) =>
    writtenNamesOf(character)
      .filter((name) => label.startsWith(name))
      .map((name) => ({ character, length: name.length })),
  );
  return matches.sort((a, b) => b.length - a.length)[0]?.character;
}

function unplace(shot: DraftShot, paragraph: number) {
  shot.paragraphs = shot.paragraphs.filter((one) => one !== paragraph);
  shot.lines = shot.lines.filter((line) => line.paragraph !== paragraph);
}

function addMentioned(source: ScriptSource, content: BreakdownContent, shot: DraftShot) {
  const mentioned = mentionedIn(content, source, shot);
  for (const character of content.characters) {
    const isSpeaking = shot.lines.some(
      (line) => line.characterId === character.id && !line.offscreen,
    );
    const isMentioned =
      writtenNamesOf(character).some((name) => mentioned.has(name) && !isSingleCharacter(name)) &&
      shot.lines.every((line) => line.characterId !== character.id);
    if ((isSpeaking || isMentioned) && !shot.cast.includes(character.id))
      shot.cast.push(character.id);
  }
}

function splitShot(
  source: ScriptSource,
  content: BreakdownContent,
  { shotId, paragraph, at }: { shotId: string; paragraph: number; at: number },
) {
  const { scene, shot, index } = findShot(content, shotId);
  if (!shot.paragraphs.includes(paragraph)) throw new OperationError('这个镜头里没有这一段');
  const text = source.paragraphs[paragraph - 1] ?? '';
  requireBoundary(text, at);
  const isStart = text.slice(0, at).trim() === '';
  if (!isStart && text.slice(at).trim() === '')
    throw new OperationError('后面没有内容，不能在这里拆开');

  const next: DraftShot = {
    ...shot,
    id: newId(content, 'shot'),
    paragraphs: shot.paragraphs.filter((one) => one >= paragraph),
    lines: [],
    cast: [...shot.cast],
  };
  shot.paragraphs = shot.paragraphs.filter(
    (one) => one < paragraph || (one === paragraph && !isStart),
  );
  if (shot.paragraphs.length === 0) throw new OperationError('前面没有内容，不能在这里拆开');

  const [first, second]: [DraftLine[], DraftLine[]] = [[], []];
  for (const line of shot.lines) {
    if (line.paragraph < paragraph || (line.paragraph === paragraph && line.end <= at)) {
      first.push(line);
    } else if (line.paragraph > paragraph || line.start >= at) {
      second.push(line);
    } else {
      // 正好拆在一句台词中间，两边合起来还是原来那一句。
      const before = trimSpan(text, { start: line.start, end: at });
      const after = trimSpan(text, { start: at, end: line.end });
      if (before && after) {
        first.push({ ...line, ...before });
        second.push({ ...line, ...after, id: newId(content, 'line') });
      } else {
        (before ? first : second).push(line);
      }
    }
  }
  shot.lines = first;
  next.lines = second;
  // 后一个镜头的动作和出场的人按它自己的原文重新写，不照抄前一个。
  const narration = next.paragraphs
    .map((number) => narrationOf(source, number, number === paragraph ? at : 0))
    .join('')
    .slice(0, SHOT_ACTION_MAX_LENGTH)
    .toWellFormed();
  const before = next.cast;
  next.cast = [];
  addMentioned(source, content, next);
  if (next.cast.length === 0) next.cast = before;
  next.action = narration || speakingAction(content, next) || shot.action;
  shot.durationMs = suggestDurationMs(source, shot);
  next.durationMs = suggestDurationMs(source, next);
  scene.shots.splice(index + 1, 0, next);
}

/** 台词太长时，在哪里拆开最合适：两句之间，或者一句里靠近中间的标点之后。找不到时返回 null。 */
export function findSplit(
  source: ScriptSource,
  shot: DraftShot,
): { paragraph: number; at: number } | null {
  const places: { paragraph: number; at: number; before: number }[] = [];
  let total = 0;
  for (const [index, line] of shot.lines.entries()) {
    const text = lineText(source, line);
    if (index > 0) places.push({ paragraph: line.paragraph, at: line.start, before: total });
    for (const match of text.matchAll(/[，。！？；、…—,.!?;～~]+/g)) {
      const end = match.index + match[0].length;
      if (/[\p{L}\p{N}]/u.test(text.slice(0, end)) && /[\p{L}\p{N}]/u.test(text.slice(end))) {
        places.push({ paragraph: line.paragraph, at: line.start + end, before: total + end });
      }
    }
    total += text.length;
  }
  const distance = (place: { before: number }) => Math.abs(place.before - total / 2);
  const best = places.reduce<(typeof places)[number] | null>(
    (chosen, place) => (chosen && distance(chosen) <= distance(place) ? chosen : place),
    null,
  );
  if (best) return { paragraph: best.paragraph, at: best.at };
  return splitMiddle(source, shot);
}

/** 没有标点的长台词：在正中间拆开，不切断英文单词。 */
function splitMiddle(source: ScriptSource, { lines }: DraftShot) {
  const [line] = lines;
  if (!line) return null;
  const text = lineText(source, line);
  const middle = Math.floor(text.length / 2);
  for (let distance = 0; distance < middle; distance += 1) {
    for (const at of [middle + distance, middle - distance]) {
      const isInWord = /[A-Za-z]/.test(text[at - 1] ?? '') && /[A-Za-z]/.test(text[at] ?? '');
      const hasBoth = HAS_WORD.test(text.slice(0, at)) && HAS_WORD.test(text.slice(at));
      if (isBoundary(text, at) && !isInWord && hasBoth) {
        return { paragraph: line.paragraph, at: line.start + at };
      }
    }
  }
  return null;
}
const HAS_WORD = /[\p{L}\p{N}]/u;

// ---- 角色 ----

export function addCharacter(content: BreakdownContent, name: string): DraftCharacter {
  if (findByName(content, name)) throw taken_(name);
  const character = {
    id: newId(content, 'character'),
    name,
    aliases: [],
    written: [],
    lookId: null,
  };
  content.characters.push(character);
  return character;
}

function addAlias(character: DraftCharacter, name: string) {
  if (ALIAS_SEPARATORS.test(name)) {
    throw new OperationError(`“${name}”里有顿号、逗号或分号，不能当别名`);
  }
  const alias = character.aliases.find((one) => one.name === name);
  if (alias) alias.confirmed = true;
  else character.aliases.push({ name, confirmed: true });
}

/** 用到 from 的地方都换成 to，再删掉 from。to 为 null 时，台词变成不知道是谁说的。 */
function replaceCharacter(content: BreakdownContent, from: string, to: string | null) {
  for (const shot of shotsOf(content)) {
    for (const line of shot.lines) if (line.characterId === from) line.characterId = to;
    const cast = shot.cast.map((id) => (id === from ? to : id)).filter((id) => id !== null);
    shot.cast = [...new Set(cast)];
  }
  content.characters = content.characters.filter((character) => character.id !== from);
}

/**
 * 这个叫法是另一个人。原文写明由这个叫法说的台词归新角色，原文提到这个叫法的镜头加上他；
 * 原来的角色如果在那个镜头里没有别的叫法、也没有说话，就不再出场。
 */
function separateAlias(
  source: ScriptSource,
  content: BreakdownContent,
  { characterId, alias }: { characterId: string; alias: string },
) {
  const original = findCharacter(content, characterId);
  if (!original.aliases.some((one) => one.name === alias)) {
    throw new OperationError(`“${original.name}”没有“${alias}”这个别名`);
  }
  original.aliases = original.aliases.filter((one) => one.name !== alias);
  const other = addCharacter(content, alias);
  dismiss(content, differentKey(original.name, alias));
  for (const shot of shotsOf(content)) {
    for (const line of shot.lines) {
      const speaker = spokenAt(source, line.paragraph, line)?.speaker;
      if (line.characterId === original.id && speaker === alias) line.characterId = other.id;
    }
    if (!shot.cast.includes(original.id)) continue;
    const mentioned = mentionedIn(content, source, shot);
    if (!mentioned.has(alias)) continue;
    const isStillThere =
      namesOf(original).some((name) => mentioned.has(name)) ||
      shot.lines.some((line) => line.characterId === original.id);
    shot.cast = isStillThere
      ? [...shot.cast, other.id]
      : shot.cast.map((id) => (id === original.id ? other.id : id));
  }
}

function replaceName(text: string, from: string, to: string, all: readonly string[]): string {
  if (!text.includes(from)) return text;
  const nameAt = nameFinder(all);
  let result = '';
  let index = 0;
  while (index < text.length) {
    const name = nameAt(text, index) ?? text.charAt(index);
    result += name === from ? to : name;
    index += name.length;
  }
  return result;
}

// ---- 完整性 ----

/**
 * 内容本身有没有坏。每次编辑之后、保存和确认之前都检查，不合格就不写入。
 * 和“要你看一眼”的问题不同：这里的都不应该发生。
 */
export function findDamage(source: ScriptSource, content: BreakdownContent): string[] {
  const problems: string[] = [];
  const shots = shotsOf(content);
  const lines = linesOf(content);
  const ids = [content.scenes, shots, lines, content.characters].flat().map((one) => one.id);
  if (new Set(ids).size !== ids.length) problems.push('编号重复');
  if (ids.some((id) => Number(/\d+$/.exec(id)?.[0]) >= content.nextId)) {
    problems.push('编号超出范围');
  }
  if (content.scenes.length > DRAFT_SCENES_MAX) problems.push(`一集最多 ${DRAFT_SCENES_MAX} 场`);
  if (shots.length > DRAFT_SHOTS_MAX) problems.push(`一集最多 ${DRAFT_SHOTS_MAX} 个镜头`);
  if (content.characters.length > DRAFT_CHARACTERS_MAX) {
    problems.push(`一集最多 ${DRAFT_CHARACTERS_MAX} 个角色`);
  }

  const exists = (number: number) => source.paragraphs[number - 1] !== undefined;
  const isSorted = (numbers: number[]) =>
    numbers.every((number, index) => index === 0 || (numbers[index - 1] ?? 0) < number);
  const known = new Set(content.characters.map((character) => character.id));
  for (const shot of shots) {
    if (!shot.paragraphs.every(exists) || !isSorted(shot.paragraphs)) {
      problems.push('镜头对应的原文不正确');
    }
    if (shot.paragraphs.some((number) => content.skipped.includes(number))) {
      problems.push('标成“不要”的原文还在镜头里');
    }
    if (shot.cast.some((id) => !known.has(id)) || new Set(shot.cast).size !== shot.cast.length) {
      problems.push('镜头里有不存在或重复的角色');
    }
    if (shot.cast.length > SHOT_CAST_MAX) problems.push(`一个镜头最多 ${SHOT_CAST_MAX} 个角色`);
    if (shot.lines.length > SHOT_LINES_MAX) {
      problems.push(`一个镜头最多 ${SHOT_LINES_MAX} 句台词`);
    }
    for (const line of shot.lines) {
      const text = source.paragraphs[line.paragraph - 1] ?? '';
      const words = lineText(source, line);
      if (
        !shot.paragraphs.includes(line.paragraph) ||
        !isBoundary(text, line.start) ||
        !isBoundary(text, line.end) ||
        words === '' ||
        words !== words.trim()
      ) {
        problems.push('台词和原文对不上');
      }
      if (words.length > LINE_TEXT_MAX_LENGTH) {
        problems.push(`一句台词最多 ${LINE_TEXT_MAX_LENGTH} 个字，请拆成几句`);
      }
      if (line.characterId !== null && !known.has(line.characterId)) {
        problems.push('台词的角色不存在');
      }
    }
    if (
      shot.lines.some(
        (line, index) => index > 0 && comparePlaces(shot.lines[index - 1] as DraftLine, line) >= 0,
      )
    ) {
      problems.push('镜头里台词的先后和原文不同');
    }
  }
  const ordered = [...lines].sort(comparePlaces);
  for (const [index, line] of ordered.entries()) {
    const previous = ordered[index - 1];
    if (previous?.paragraph === line.paragraph && previous.end > line.start) {
      problems.push('同一句原文用了两次');
    }
  }
  if (!content.skipped.every(exists) || !isSorted(content.skipped)) {
    problems.push('标成“不要”的原文不正确');
  }

  if (content.dismissed.length > DRAFT_DISMISSED_MAX) {
    problems.push(`最多把 ${DRAFT_DISMISSED_MAX} 处标成“不用处理”`);
  }

  const names = content.characters.flatMap(namesOf);
  if (names.some((name) => name.trim() === '')) problems.push('角色没有称呼');
  if (new Set(names).size !== names.length) problems.push('两个角色的称呼或别名重复');
  if (![...content.withoutShot, ...content.notDialogue].every(exists)) {
    problems.push('模型说明的段落不存在');
  }
  if (content.characters.some((character) => character.aliases.length > ALIASES_MAX)) {
    problems.push(`一个角色最多 ${ALIASES_MAX} 个别名`);
  }
  return [...new Set(problems)];
}
