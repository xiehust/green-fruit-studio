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
  afterColon,
  hasWord,
  labelBefore,
  nameFinder,
  possibleSpeech,
  type ScriptSource,
  type Span,
  trimSpan,
  unspokenSpans,
  without,
} from './script.ts';
import { ALIAS_SEPARATORS, ALIASES_MAX, isSingleCharacter } from './settings.ts';
import { SHOT_ACTION_MAX_LENGTH } from './shot-texts.ts';
import {
  LINE_TEXT_MAX_LENGTH,
  LINE_TONE_MAX_LENGTH,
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
      const { shot } = findShot(content, operation.shotId);
      if (changes.action !== undefined && changes.action !== shot.action) {
        shot.isRewritten = true;
        // 刚看过、改过，之前提醒的不再算数。
        delete shot.leftover;
      }
      Object.assign(shot, changes);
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
      if (next.isRewritten) shot.isRewritten = true;
      const left = [...(shot.leftover ?? []), ...(next.leftover ?? [])];
      setLeftover(
        shot,
        left.filter(
          (one) =>
            !shot.paragraphs.includes(one) ||
            spokenInAction(source, shot, one).length > 0 ||
            unsureLabels(source, content, shot, one).length > 0,
        ),
      );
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
      unplace(source, content, shot, operation.paragraph);
      return;
    }
    case 'skip_paragraphs': {
      requireParagraphs(source, operation.paragraphs);
      const rest = content.skipped.filter((one) => !operation.paragraphs.includes(one));
      content.skipped = operation.skipped ? union(rest, operation.paragraphs) : rest;
      if (!operation.skipped) return;
      for (const paragraph of operation.paragraphs) {
        // 先都写下来，再一起拿走：拿走前一个镜头的台词之后，剩下的叙述就不一样了。
        const written = writtenOf(source, content, paragraph);
        for (const shot of shotsOf(content)) unplace(source, content, shot, paragraph, written);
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
      const { shot } = findShot(content, shotId);
      const like = describeSpeech(source, content, paragraph, span.start);
      const before = writtenOf(source, content, paragraph);
      content.skipped = content.skipped.filter((one) => one !== paragraph);
      addLine(content, shot, {
        paragraph,
        ...span,
        ...like,
        characterId: characterId ?? like.characterId,
      });
      // 这一段原来当作叙述写进了动作，现在这几个字是台词，不再写在动作里。
      const after = writtenOf(source, content, paragraph);
      before.some((one, index) => replaceCopied(content, shot, one, after[index] ?? ''));
      // 没能去掉的，提醒主人看。叙述里本来就还有同样几个字的，不算。
      const isNarrated = after.some((one) => one !== '' && shot.action.includes(one));
      const words = text.slice(span.start, span.end);
      const isLeft = spokenInAction(source, shot, paragraph).includes(words);
      const isUnsure = unsureLabels(source, content, shot, paragraph).length > 0;
      if (isUnsure || (isLeft && !(isNarrated && after.some((one) => one.includes(words))))) {
        setLeftover(shot, [...(shot.leftover ?? []), paragraph]);
      }
      return;
    }
    case 'edit_line':
      Object.assign(findLine(content, operation.lineId).line, defined(operation.changes));
      return;
    case 'move_line': {
      const { shot, line } = findLine(content, operation.lineId);
      const target = findShot(content, operation.shotId).shot;
      if (target === shot) return;
      const isAllSpeech = narrationOf(source, content, line.paragraph) === '';
      shot.lines.splice(shot.lines.indexOf(line), 1);
      // 这一段的内容都搬走了，就不再算在原来的镜头里。
      const isLeft = shot.lines.some((one) => one.paragraph === line.paragraph);
      if (!isLeft && isAllSpeech) unplace(source, content, shot, line.paragraph);
      target.paragraphs = union(target.paragraphs, [line.paragraph]);
      target.lines.push(line);
      target.lines.sort(comparePlaces);
      return;
    }
    case 'remove_line': {
      const { shot, line } = findLine(content, operation.lineId);
      const before = writtenOf(source, content, line.paragraph);
      shot.lines.splice(shot.lines.indexOf(line), 1);
      // 标成台词时从动作里去掉的字，现在又是叙述了，放回原来的地方。
      const after = writtenOf(source, content, line.paragraph);
      before.some((one, index) => replaceCopied(content, shot, one, after[index] ?? ''));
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
  durationMs: suggestDurationMs({ paragraphs: [], shapes: [] }, { lines: [], action: '' }),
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

/** 每一段里的台词，按先后。要看很多段时只算一次。 */
export function linesByParagraph(content: BreakdownContent): Map<number, DraftLine[]> {
  return Map.groupBy(linesOf(content).sort(comparePlaces), (line) => line.paragraph);
}

const linesIn = (content: BreakdownContent, paragraph: number): DraftLine[] =>
  linesOf(content)
    .filter((line) => line.paragraph === paragraph)
    .sort(comparePlaces);

/**
 * 每句台词前面、冒号之前的写法，例如“林晚看着顾北辰”。同一个人接着说的，和前一句一样；前面没有
 * 冒号的没有。
 */
export function speakerLabels(
  { paragraphs }: ScriptSource,
  content: BreakdownContent,
): Map<string, string> {
  const labels = new Map<string, string>();
  for (const [paragraph, lines] of linesByParagraph(content)) {
    const text = paragraphs[paragraph - 1] ?? '';
    let current: string | null = null;
    let from = 0;
    for (const line of lines) {
      current = labelBefore(text, from, line.start)?.label ?? current;
      if (current) labels.set(line.id, current);
      from = line.end;
    }
  }
  return labels;
}

/** 冒号前面写的是不是他：以他的称呼开头，后面可以有动作，例如“老周笑着说”。 */
const isNamed = (content: BreakdownContent, characterId: string | null) => (label: string) =>
  content.characters.some(
    (one) => one.id === characterId && writtenNamesOf(one).some((name) => label.startsWith(name)),
  );

/** 已经有台词的一段里，还有哪些字没有人念。 */
export function unspokenIn(
  { paragraphs, shapes }: ScriptSource,
  content: BreakdownContent,
  paragraph: number,
  lines: readonly DraftLine[],
): Span[] {
  const shape = shapes[paragraph - 1];
  if (!shape) return [];
  const spoken = lines.map(({ start, end, characterId }) => ({
    start,
    end,
    // 还不知道是谁时，会先问是谁说的，不用再问一遍前面的称呼。
    isNamed: characterId === null ? () => true : isNamed(content, characterId),
  }));
  return unspokenSpans(paragraphs[paragraph - 1] ?? '', shape, spoken);
}

const OFFSCREEN =
  /心声|心聲|内心|內心|心里|心裡|心想|画外|畫外|旁白|独白|獨白|(?:^|[^a-z])(?:o\.?s|v\.?o|o\.?c)(?:$|[^a-z])/i;

/** 写明了不在画面里说，例如“林晚（OS）”“心声”。 */
export const saysOffscreen = (text: string) => OFFSCREEN.test(text.normalize('NFKC'));

/**
 * 主人把原文里的一句话加成台词时，先填好是谁、什么语气，之后可以改。只在很确定时填：接着同一个人
 * 前一句说的，或者冒号前面正好是一个角色的称呼。
 */
function describeSpeech(
  source: ScriptSource,
  content: BreakdownContent,
  paragraph: number,
  start: number,
): Pick<DraftLine, 'characterId' | 'tone' | 'offscreen'> {
  const text = source.paragraphs[paragraph - 1] ?? '';
  const others = linesIn(content, paragraph);
  const before = others.filter((line) => line.end <= start).at(-1);
  const from = before?.end ?? 0;
  const lead = labelBefore(text, from, start);
  if (!lead && before) {
    const { characterId, tone, offscreen } = before;
    return { characterId, tone, offscreen };
  }
  const asides = source.shapes[paragraph - 1]?.asides ?? [];
  const tone = asides
    .filter((aside) => aside.start >= from && aside.end <= start)
    .map((aside) => text.slice(aside.start + 1, aside.end - 1).trim())
    .join('，')
    .slice(0, LINE_TONE_MAX_LENGTH)
    .toWellFormed();
  const character = lead ? findWritten(content, lead.label) : undefined;
  const offscreen = OFFSCREEN.test(`${lead?.label ?? ''}，${tone}`.normalize('NFKC'));
  return { characterId: character?.id ?? null, tone, offscreen };
}

/**
 * 冒号前面除了称呼，还写着动作。不知道是谁说的，或者不是以他的称呼开头（“有人喊：开门！”是陆沉说的），
 * 就分不出来：不是现成的称呼就当作动作留下。
 */
function isActionLabel(content: BreakdownContent, characterId: string | null, label: string) {
  const speaker = content.characters.find((one) => one.id === characterId);
  const name = speaker && writtenNamesOf(speaker).find((one) => label.startsWith(one));
  if (name === undefined) {
    return hasWord(label) && !findWritten(content, label) && !OFFSCREEN.test(label);
  }
  const rest = label.slice(name.length);
  return [...rest].length >= 2 && !OFFSCREEN.test(rest.normalize('NFKC'));
}

/** 台词前面、不是以说话人的称呼开头的几个字，动作里留着。可能是动作，也可能是没有记下来的称呼。 */
export function unsureLabels(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  paragraph: number,
): string[] {
  const text = source.paragraphs[paragraph - 1] ?? '';
  let previous = 0;
  return linesIn(content, paragraph).flatMap((line) => {
    const label = labelBefore(text, previous, line.start)?.label;
    previous = line.end;
    const isUnsure =
      label !== undefined &&
      line.characterId !== null &&
      shot.lines.includes(line) &&
      !isNamed(content, line.characterId)(label) &&
      isActionLabel(content, line.characterId, label);
    return isUnsure && shot.action.includes(label) ? [label] : [];
  });
}

const wordCount = (text: string) => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

/** 除了角色的称呼，没有别的字。 */
function isOnlyNames(content: BreakdownContent, text: string): boolean {
  const names = content.characters.flatMap(writtenNamesOf).sort((a, b) => b.length - a.length);
  return !hasWord(names.reduce((rest, name) => rest.replaceAll(name, ' '), text));
}

/**
 * 一段里叙述的部分，从 from 开始：去掉已经是台词的、台词前面的称呼和引号。一句台词都没有时，
 * 是整段。还没有人念的字会另外问主人；没有问清楚之前仍算叙述，不然答“不用念”之后，动作就缺了这几个字。
 */
export function narrationOf(
  source: ScriptSource,
  content: BreakdownContent,
  paragraph: number,
  from = 0,
  { withoutAsked = false } = {},
): string {
  const text = source.paragraphs[paragraph - 1] ?? '';
  const spoken = linesIn(content, paragraph);
  let previous = 0;
  const holes = spoken.flatMap((line) => {
    const lead = labelBefore(text, previous, line.start);
    previous = line.end;
    const isQuoted = source.shapes[paragraph - 1]?.quotes.some(
      (quote) => quote.start <= line.start && line.end <= quote.end,
    );
    // “林晚看着陆沉：”是动作，留下；“老周：”“林晚（OS）：”只是称呼。
    const isAction = lead !== null && isActionLabel(content, line.characterId, lead.label);
    return [
      ...(lead ? [{ start: isAction ? lead.colon : lead.start, end: line.start }] : []),
      isQuoted ? { start: line.start - 1, end: line.end + 1 } : line,
    ];
  });
  const asked = withoutAsked ? unspokenIn(source, content, paragraph, spoken) : [];
  const left = [...holes, ...asked].sort((a, b) => a.start - b.start);
  const words = without([{ start: from, end: text.length }], left)
    .map(({ start, end }) => text.slice(start, end))
    .join('')
    .replace(/^[^\p{L}\p{N}“「『"＂（(【[]+/u, '')
    .trim();
  // “阿诚　　走吧。”没有冒号，台词之外只剩一个称呼，不是动作。
  if (spoken.length > 0 && isOnlyNames(content, words)) return '';
  return hasWord(words) ? words : '';
}

/** 动作里可能怎么照抄这一段：还没有人念的字，程序会写进去，模型多半不写。 */
const writtenOf = (source: ScriptSource, content: BreakdownContent, paragraph: number) => [
  narrationOf(source, content, paragraph),
  narrationOf(source, content, paragraph, 0, { withoutAsked: true }),
];

/** 这个镜头里已经是台词、动作里却还写着的字。只有一个字的到处都是，不算。 */
export const spokenInAction = (
  source: ScriptSource,
  { action, lines }: DraftShot,
  paragraph: number,
): string[] =>
  lines
    .filter((line) => line.paragraph === paragraph)
    .map((line) => lineText(source, line))
    .filter((words) => wordCount(words) >= 2 && action.includes(words));

function placeParagraphs(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  numbers: readonly number[],
) {
  requireParagraphs(source, numbers);
  content.skipped = content.skipped.filter((one) => !numbers.includes(one));
  shot.paragraphs = union(shot.paragraphs, numbers);
  setLeftover(
    shot,
    (shot.leftover ?? []).filter((one) => !numbers.includes(one)),
  );
  for (const paragraph of shot.paragraphs.filter((one) => numbers.includes(one))) {
    draftLines(source, content, shot, paragraph);
    // 叙述接在动作后面，否则放进来的内容不会出现在画面里。
    const narration = narrationOf(source, content, paragraph);
    if (narration && !shot.action.includes(narration)) {
      shot.action = joinAction(shot.action, narration);
    }
  }
}

/** 冒号前面正好是一个角色的称呼时，后面的就是他的台词。别的写法不猜，留着问主人。 */
function draftLines(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  paragraph: number,
) {
  const text = source.paragraphs[paragraph - 1] ?? '';
  const shape = source.shapes[paragraph - 1];
  const existing = linesIn(content, paragraph);
  if (!shape) return;
  const label = labelBefore(text, 0, afterColon(shape) ?? 0)?.label ?? '';
  const isCertain = label !== '' && findWritten(content, label) !== undefined;
  const spans =
    existing.length > 0
      ? unspokenIn(source, content, paragraph, existing)
      : isCertain
        ? without(possibleSpeech(text, shape), shape.asides)
        : [];
  for (const span of spans) {
    const trimmed = trimSpan(text, span);
    if (!trimmed || !hasWord(text.slice(trimmed.start, trimmed.end))) continue;
    const like = describeSpeech(source, content, paragraph, trimmed.start);
    for (const piece of splitLongSpan(text, trimmed)) {
      addLine(content, shot, { paragraph, ...piece, ...like });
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

/** 从镜头里拿出一段。动作里照抄的那段叙述也拿走，不然原文说没有镜头，镜头里却还写着它。 */
function unplace(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  paragraph: number,
  written = writtenOf(source, content, paragraph),
) {
  if (!shot.paragraphs.includes(paragraph)) return;
  const spoken = spokenInAction(source, shot, paragraph);
  shot.paragraphs = shot.paragraphs.filter((one) => one !== paragraph);
  shot.lines = shot.lines.filter((line) => line.paragraph !== paragraph);
  takeOut(source, content, shot, paragraph, written);
  // 台词也写进了动作的，跟着这一段走了，动作里却还有。
  if (spoken.some((words) => shot.action.includes(words))) {
    setLeftover(shot, [...(shot.leftover ?? []), paragraph]);
  }
}

/** 一句到这里结束。省略号和引号后面常常还接着同一句，分不清，不算。 */
const ENDED = /[。！？!?；;]$/;

/** 这一段叙述原样写在动作的哪里。前后都要正好是句子的分界，不然只是别的句子里碰巧有这几个字。 */
function findCopies(action: string, narration: string): number[] {
  const places: number[] = [];
  for (let at = action.indexOf(narration); at !== -1; at = action.indexOf(narration, at + 1)) {
    const before = action.slice(0, at);
    const after = action.slice(at + narration.length);
    const isStart = before === '' || ENDED.test(before);
    if (isStart && isEnd(narration, after)) places.push(at);
  }
  return places;
}
const isEnd = (narration: string, after: string) =>
  after === '' ||
  /^[；;]/.test(after) ||
  (ENDED.test(narration) && !/^[。！？!?…”"』」）)]/.test(after));

/**
 * 把动作里照抄的一段叙述换掉，after 为空就是去掉。只有程序或模型照抄的、前后都分得清的才换；主人改写过
 * 动作、或者只是别的句子里有这几个字时，一个字都不动，返回 false。
 */
function replaceCopied(
  content: BreakdownContent,
  shot: DraftShot,
  before: string,
  after: string,
): boolean {
  if (before === '' || shot.isRewritten) return false;
  const [at] = findCopies(shot.action, before);
  if (at === undefined) return false;
  let head = shot.action.slice(0, at);
  let tail = shot.action.slice(at + before.length);
  if (after === '') {
    // 去掉之后，不留下用来隔开的分号。
    if (head === '' || ENDED.test(head)) tail = tail.replace(/^[；;]/, '');
    if (tail === '') head = head.replace(/[；;]$/, '');
  } else if (/^[^；;]/.test(tail) && /[\p{L}\p{N}]$/u.test(after)) {
    // 句号跟着台词一起走了，和后面一句隔开。
    tail = `；${tail}`;
  }
  const action = `${head}${after}${tail}`;
  // 本来就到上限的，多一个分号也放不下。
  if (action.length > SHOT_ACTION_MAX_LENGTH) return false;
  shot.action = action || speakingAction(content, shot);
  return true;
}

/** 一段原文已经不在这个镜头里了，动作里照抄的也去掉。拿不准的不动，记下来提醒主人看。 */
function takeOut(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  paragraph: number,
  written: readonly string[],
) {
  const remind = () => setLeftover(shot, [...(shot.leftover ?? []), paragraph]);
  const narration = written.find((one) => one !== '' && shot.action.includes(one));
  if (narration === undefined) {
    if (hasPiece(shot.action, written[0] ?? '')) remind();
    return;
  }
  // 两段写得一样、动作里只有一份时，那一份属于还在的那段。
  const same = shot.paragraphs.filter((one) =>
    writtenOf(source, content, one).includes(narration),
  ).length;
  const copies = () => findCopies(shot.action, narration).length;
  if (same > 0 && copies() <= same) return;
  // 同一句写了几份时，只去掉一份，多的让主人看。
  if (!replaceCopied(content, shot, narration, '') || copies() > same) remind();
}

/** 只写着这一段的一部分，例如它从中间拆给了几个镜头。太短的多半是碰巧，不算。 */
const hasPiece = (action: string, narration: string) =>
  (narration.match(/[^，,。！？!?；;]+/g) ?? []).some(
    (piece) => wordCount(piece) >= 4 && action.includes(piece.trim()),
  );

/**
 * 一段从中间拆开，后半句给了后一个镜头，这里只留前半句。这个镜头写的可能也只是这一段的一部分（已经拆过
 * 一次），所以从后半句往回找，看前面接着的是不是同一段的字。找不准时不动，返回 false。
 */
function dropMoved(shot: DraftShot, whole: string, moved: string): boolean {
  if (shot.isRewritten || !whole.endsWith(moved)) return false;
  const before = whole.slice(0, -moved.length);
  const { action } = shot;
  for (let at = action.indexOf(moved); at !== -1; at = action.indexOf(moved, at + 1)) {
    let length = 0;
    while (
      length < at &&
      length < before.length &&
      action.at(at - length - 1) === before.at(-length - 1)
    ) {
      length += 1;
    }
    const head = action.slice(0, at - length);
    const tail = action.slice(at + moved.length);
    if (length === 0 || !(head === '' || ENDED.test(head)) || !isEnd(moved, tail)) continue;
    shot.action = `${action.slice(0, at)}${tail}`;
    return true;
  }
  return false;
}

function setLeftover(shot: DraftShot, paragraphs: readonly number[]) {
  const left = union(paragraphs, []);
  if (left.length > 0) shot.leftover = left;
  else delete shot.leftover;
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
  scene.shots.splice(index + 1, 0, next);
  // 后一个镜头的动作和出场的人按它自己的原文重新写，不照抄前一个。
  const narration = next.paragraphs
    .map((number) => narrationOf(source, content, number, number === paragraph ? at : 0))
    .join('')
    .slice(0, SHOT_ACTION_MAX_LENGTH)
    .toWellFormed();
  const before = next.cast;
  next.cast = [];
  addMentioned(source, content, next);
  if (next.cast.length === 0) next.cast = before;
  const written = narration || speakingAction(content, next);
  // 重新写的动作和前一个没有关系。实在没有可写的才沿用。
  if (written) {
    next.action = written;
    delete next.isRewritten;
    delete next.leftover;
  }
  // 后一个镜头写了的，前一个不再写一遍。从最后一段开始，前面还是完整的句子时才找得准。
  for (const number of next.paragraphs.toReversed()) {
    if (!shot.paragraphs.includes(number)) {
      takeOut(source, content, shot, number, writtenOf(source, content, number));
    } else {
      // 一段从中间拆开，前一个只留前半句。
      const moved = narrationOf(source, content, number, at);
      if (moved === '' || !shot.action.includes(moved)) continue;
      if (dropMoved(shot, narrationOf(source, content, number), moved)) continue;
      setLeftover(shot, [...(shot.leftover ?? []), number]);
    }
  }
  shot.durationMs = suggestDurationMs(source, shot);
  next.durationMs = suggestDurationMs(source, next);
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
      if (hasWord(text.slice(0, end)) && hasWord(text.slice(end))) {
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
      const hasBoth = hasWord(text.slice(0, at)) && hasWord(text.slice(at));
      if (isBoundary(text, at) && !isInWord && hasBoth) {
        return { paragraph: line.paragraph, at: line.start + at };
      }
    }
  }
  return null;
}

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
  const labels = speakerLabels(source, content);
  for (const shot of shotsOf(content)) {
    for (const line of shot.lines) {
      const label = labels.get(line.id);
      if (line.characterId === original.id && label === alias) line.characterId = other.id;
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
  const described = [...content.withoutShot.map((one) => one.paragraph), ...content.notDialogue];
  if (!described.every(exists)) {
    problems.push('模型说明的段落不存在');
  }
  if (content.characters.some((character) => character.aliases.length > ALIASES_MAX)) {
    problems.push(`一个角色最多 ${ALIASES_MAX} 个别名`);
  }
  return [...new Set(problems)];
}
