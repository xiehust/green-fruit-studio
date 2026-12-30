import {
  ALIAS_SEPARATORS,
  ALIASES_MAX,
  addCharacter,
  addLine,
  type BreakdownContent,
  CAMERA_MOVE_LABELS,
  checkBreakdown,
  comparePlaces,
  DRAFT_CHARACTERS_MAX,
  DRAFT_PROPS_MAX,
  DRAFT_SCENES_MAX,
  DRAFT_SHOTS_MAX,
  type DraftCharacter,
  type DraftLine,
  type DraftShot,
  emptyShot,
  findByName,
  findDamage,
  groupSegments,
  hasWord,
  type IssueCode,
  isPronoun,
  LINE_TONE_MAX_LENGTH,
  labelBefore,
  linesOf,
  lineText,
  namesOf,
  newId,
  OMIT_REASONS,
  SCENE_SETTINGS,
  SCENE_TIME_MAX_LENGTH,
  type ScriptSource,
  SETTING_NAME_MAX_LENGTH,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_CAST_MAX,
  SHOT_LINES_MAX,
  SHOT_SIZE_LABELS,
  type Span,
  shotsOf,
  splitLongSpan,
  suggestDurationMs,
  trimSpan,
  uncoveredParagraphs,
  wholeSpeech,
  without,
} from '@green-fruit/shared';
import { SEGMENT_LIMITS } from './estimate.ts';

/**
 * 把模型的回答变成拆分稿。模型的输出一律不可信：只取认得的字段，编号要存在，台词要能在原文里
 * 逐字找到，找不到就不要。能用的都留下，不能用的写进 problems，用来重问和告诉主人。
 */
export interface ReadAnswer {
  content: BreakdownContent;
  /** 哪里不合格，每条都写明位置。为空就是合格。 */
  problems: string[];
  /** 丢了多少：没有去处的段落和台词。两次都不合格时，用丢得少的那次。 */
  missing: number;
}

export function readAnswer(source: ScriptSource, title: string, value: unknown): ReadAnswer {
  const reader = new AnswerReader(source, title);
  reader.read(value);
  const { content, problems } = reader;
  const damage = findDamage(source, content);
  if (damage.length > 0) throw new Error(`拆分稿不完整：${damage.join('；')}`);
  return { content, problems: [...new Set(problems)], missing: reader.missing };
}

/** 两次回答里用哪一次。 */
export const isBetterAnswer = (next: ReadAnswer, previous: ReadAnswer): boolean =>
  next.missing !== previous.missing
    ? next.missing < previous.missing
    : next.problems.length <= previous.problems.length;

type Fields = Record<string, unknown>;
const asFields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {};
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** 去掉数据库存不了的字符，太长的截断。 */
function asText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const clean = value.replaceAll('\0', '').replace(/\s+/g, ' ').trim();
  return clean.slice(0, max).toWellFormed().trim();
}
const excerpt = (text: string) => {
  const characters = [...text.trim()];
  return characters.length > 30 ? `${characters.slice(0, 28).join('')}……` : characters.join('');
};

/** 一个镜头最多写几秒。再长的视频模型也生成不了。 */
const SHOT_SECONDS_MAX = SEGMENT_LIMITS.maxMs / 1000;

class AnswerReader {
  readonly source: ScriptSource;
  readonly content: BreakdownContent;
  readonly problems: string[] = [];
  missing = 0;
  /** 写明了几秒的镜头。只有 agent 交的有，发给语言模型的格式里没有这一项。 */
  readonly #seconds = new Map<string, number>();

  constructor(source: ScriptSource, title: string) {
    this.source = source;
    this.content = {
      title,
      nextId: 1,
      scenes: [],
      characters: [],
      props: [],
      skipped: [],
      withoutShot: [],
      notDialogue: [],
      dismissed: [],
    };
  }

  read(value: unknown) {
    const answer = asFields(value);
    if (!Array.isArray(answer.scenes) || answer.scenes.length === 0) {
      this.problems.push('scenes 里没有任何场');
    }
    this.readCharacters(asList(answer.characters));
    this.readProps(asList(answer.props));
    for (const scene of asList(answer.scenes)) this.readScene(asFields(scene));
    for (const shot of shotsOf(this.content)) {
      const seconds = this.#seconds.get(shot.id);
      shot.durationMs = seconds ? seconds * 1000 : suggestDurationMs(this.source, shot);
    }
    this.fillShortSegments();
    this.readOmitted(asList(answer.withoutShot));
    this.content.notDialogue = [
      ...new Set(asList(answer.notDialogue).filter((one) => this.exists(one))),
    ].sort((a, b) => a - b);
    this.checkMissing();
    this.checkOrder();
    this.checkAgainstSource();
  }

  private exists(value: unknown): value is number {
    return Number.isInteger(value) && this.source.paragraphs[(value as number) - 1] !== undefined;
  }

  /** 模型写明不用拍的段落。 */
  private readOmitted(list: unknown[]) {
    const omitted = new Map(
      list.map(asFields).flatMap(({ paragraph, why }) => {
        if (!this.exists(paragraph)) return [];
        return [[paragraph, OMIT_REASONS.find((one) => one === why) ?? 'note'] as const];
      }),
    );
    this.content.withoutShot = [...omitted]
      .map(([paragraph, why]) => ({ paragraph, why }))
      .sort((a, b) => a.paragraph - b.paragraph);
  }

  /** 最后剩下的一段太短时加长，否则确认之后不能生成。 */
  private fillShortSegments() {
    for (const { shots } of this.content.scenes) {
      for (const group of groupSegments(shots, SEGMENT_LIMITS)) {
        const total = group.reduce((sum, shot) => sum + shot.durationMs, 0);
        const last = group.at(-1);
        if (last) last.durationMs += Math.max(0, SEGMENT_LIMITS.minMs - total);
      }
    }
  }

  private isInScript(name: string) {
    return this.source.paragraphs.some((text) => text.includes(name));
  }

  // ---- 角色和道具 ----

  private readCharacters(list: unknown[]) {
    const entries = list.map(asFields).map(({ name, aliases }) => ({
      name: asText(name, SETTING_NAME_MAX_LENGTH),
      aliases: asList(aliases).map((alias) => asText(alias, SETTING_NAME_MAX_LENGTH)),
    }));
    for (const { name, aliases } of entries) {
      if (name === '' || isPronoun(name)) continue;
      // 已经是前面某个角色的别名，说明是同一个人。
      const character = findByName(this.content, name) ?? this.create(name);
      if (!character) continue;
      if (!this.isInScript(name)) {
        this.problems.push(`characters 里的“${name}”，原文里没有这个叫法`);
      }
      for (const alias of aliases) this.suspect(character, alias);
    }
  }

  private create(name: string): DraftCharacter | null {
    if (this.content.characters.length >= DRAFT_CHARACTERS_MAX) return null;
    return addCharacter(this.content, name);
  }

  /** 模型说是同一个人。先记下，由主人确认。 */
  private suspect(character: DraftCharacter, alias: string) {
    if (alias === '' || isPronoun(alias) || ALIAS_SEPARATORS.test(alias)) return;
    if (findByName(this.content, alias)) return;
    if (!this.isInScript(alias)) {
      this.problems.push(`${character.name}的别名“${alias}”，原文里没有这个叫法`);
      return;
    }
    if (character.aliases.length < ALIASES_MAX)
      character.aliases.push({ name: alias, confirmed: false });
  }

  /** 按称呼找角色。没有列出来、但原文里有的，补上。 */
  private person(value: unknown, where: string): DraftCharacter | null {
    const name = asText(value, SETTING_NAME_MAX_LENGTH);
    if (name === '') return null;
    const known = findByName(this.content, name);
    if (known) return known;
    if (isPronoun(name)) {
      this.problems.push(`${where}写的是“${name}”，要写出是哪个角色`);
      return null;
    }
    if (!this.isInScript(name)) {
      this.problems.push(`${where}的“${name}”，原文里没有这个叫法，characters 里也没有`);
      return null;
    }
    return this.create(name);
  }

  private readProps(list: unknown[]) {
    const props = new Set<string>();
    for (const value of list) {
      const name = asText(value, SETTING_NAME_MAX_LENGTH);
      if (name === '' || props.size >= DRAFT_PROPS_MAX) continue;
      if (this.isInScript(name)) props.add(name);
      else this.problems.push(`props 里的“${name}”，原文里没有这个叫法`);
    }
    this.content.props = [...props];
  }

  // ---- 场和镜头 ----

  private readScene(fields: Fields) {
    if (this.content.scenes.length >= DRAFT_SCENES_MAX) return;
    const { setting } = fields;
    const scene = {
      id: newId(this.content, 'scene'),
      location: asText(fields.location, SETTING_NAME_MAX_LENGTH),
      time: asText(fields.time, SCENE_TIME_MAX_LENGTH),
      setting: SCENE_SETTINGS.find((one) => one === setting) ?? null,
      shots: [] as DraftShot[],
    };
    this.content.scenes.push(scene);
    for (const shot of asList(fields.shots)) {
      if (shotsOf(this.content).length >= DRAFT_SHOTS_MAX) break;
      this.readShot(scene.shots, asFields(shot));
    }
    // 里面没有一个能用的镜头，这一场也没有意义。
    if (scene.shots.length === 0) {
      this.content.scenes.pop();
      this.problems.push(`scenes 第 ${this.content.scenes.length + 1} 场没有镜头`);
    }
  }

  private readShot(shots: DraftShot[], fields: Fields) {
    const shot = emptyShot(newId(this.content, 'shot'));
    shots.push(shot);
    const where = `第 ${shotsOf(this.content).length} 个镜头`;
    shot.size = this.choose(fields.size, SHOT_SIZE_LABELS, `${where}的 size`);
    shot.cameraMove = this.choose(fields.camera, CAMERA_MOVE_LABELS, `${where}的 camera`);
    shot.action = asText(fields.action, SHOT_ACTION_MAX_LENGTH);
    const { seconds } = fields;
    if (seconds !== undefined) {
      if (typeof seconds === 'number' && this.isLength(seconds))
        this.#seconds.set(shot.id, seconds);
      else this.problems.push(`${where}的 seconds 要是 1 到 ${SHOT_SECONDS_MAX} 的整数`);
    }

    for (const number of asList(fields.paragraphs)) {
      if (!this.exists(number)) {
        this.problems.push(`${where}的 paragraphs 里有 ${describe(number)}，原文没有这一段`);
      } else if (!shot.paragraphs.includes(number)) {
        shot.paragraphs.push(number);
      }
    }
    shot.paragraphs.sort((a, b) => a - b);
    for (const line of asList(fields.lines)) this.readLine(shot, asFields(line), where);
    for (const value of asList(fields.cast)) {
      const character = this.person(value, `${where}的 cast `);
      if (!character || shot.cast.includes(character.id)) continue;
      if (shot.cast.length < SHOT_CAST_MAX) shot.cast.push(character.id);
    }
    // 说话的人没有写进 cast，又没有说是画外音，就当他在画面里。
    for (const { characterId, offscreen } of shot.lines) {
      if (characterId === null || offscreen || shot.cast.includes(characterId)) continue;
      if (shot.cast.length < SHOT_CAST_MAX) shot.cast.push(characterId);
    }
    if (shot.action === '' && shot.lines.length === 0 && shot.paragraphs.length === 0) {
      shots.pop();
      this.problems.push(`${where}是空的`);
      return;
    }
    if (shot.action === '') this.problems.push(`${where}没有写 action`);
    this.splitCrowded(shots, shot);
  }

  private isLength(seconds: number) {
    return Number.isInteger(seconds) && seconds > 0 && seconds <= SHOT_SECONDS_MAX;
  }

  /** 一个镜头的台词太多，存不下。按上限分开，内容不变。 */
  private splitCrowded(shots: DraftShot[], shot: DraftShot) {
    while (shot.lines.length > SHOT_LINES_MAX && shotsOf(this.content).length < DRAFT_SHOTS_MAX) {
      // 分开之后原来的秒数就不对了。
      this.#seconds.delete(shot.id);
      const lines = shot.lines.splice(0, SHOT_LINES_MAX);
      const next = shot.lines[0] as DraftLine;
      const id = newId(this.content, 'shot');
      const paragraphs = shot.paragraphs.filter((one) => one <= next.paragraph);
      shots.splice(-1, 0, { ...shot, id, lines, paragraphs });
      const used = new Set(shot.lines.map((line) => line.paragraph));
      shot.paragraphs = shot.paragraphs.filter((one) => one > next.paragraph || used.has(one));
    }
    shot.lines.splice(SHOT_LINES_MAX);
  }

  private choose<T extends string>(value: unknown, labels: Record<T, string>, where: string) {
    const values = Object.keys(labels) as T[];
    const found = values.find((one) => one === value || labels[one] === value);
    if (!found) this.problems.push(`${where} 是 ${describe(value)}，不在允许的值里`);
    return found ?? null;
  }

  // ---- 台词 ----

  private readLine(shot: DraftShot, fields: Fields, shotWhere: string) {
    const { paragraph } = fields;
    if (!this.exists(paragraph)) {
      this.problems.push(`${shotWhere}的台词写的是 ${describe(paragraph)} 段，原文没有这一段`);
      return;
    }
    const text = this.source.paragraphs[paragraph - 1] ?? '';
    const where = `${shotWhere}、第 ${paragraph} 段的台词`;
    const speaker = this.person(fields.speaker, `${where}，speaker `);
    const found = this.findSpan(paragraph, fields.quote, speaker, where);
    if (!found) return;
    const spans = this.withoutUsed(paragraph, found).flatMap((span) => splitLongSpan(text, span));
    if (spans.length === 0) {
      this.problems.push(`${where}已经用过了，每句只能放一次`);
      return;
    }
    for (const span of spans) {
      addLine(this.content, shot, {
        paragraph,
        ...span,
        characterId: speaker?.id ?? null,
        tone: asText(fields.tone, LINE_TONE_MAX_LENGTH),
        offscreen: fields.offscreen === true,
      });
    }
  }

  /**
   * 模型引用的是原文的哪几个字。逐字找不到就不接受，不猜，也不替它改。填 null 只有一个意思：
   * 从第一个冒号之后到结尾，没有冒号就是整段。
   */
  private findSpan(
    paragraph: number,
    value: unknown,
    speaker: DraftCharacter | null,
    where: string,
  ): Span | null {
    const text = this.source.paragraphs[paragraph - 1] ?? '';
    const shape = this.source.shapes[paragraph - 1];
    const quote = typeof value === 'string' ? value.trim() : '';
    const span = quote === '' ? shape && wholeSpeech(text, shape) : this.locate(paragraph, quote);
    if (!span) {
      this.problems.push(
        quote === ''
          ? `${where}，冒号后面没有字`
          : `${where}“${excerpt(quote)}”，在这一段里找不到一模一样的。原文是“${excerpt(text)}”`,
      );
      return null;
    }
    const said = this.withPunctuation(text, withoutLabel(text, span, speaker));
    if (said && hasWord(text.slice(said.start, said.end))) return said;
    this.problems.push(`${where}“${excerpt(quote)}”里没有字`);
    return null;
  }

  /** 同一段里同样的话出现几次时，用还没有用过的那一次。 */
  private locate(paragraph: number, quote: string): Span | null {
    const text = this.source.paragraphs[paragraph - 1] ?? '';
    if (!quote.isWellFormed()) return null;
    const places: Span[] = [];
    for (let from = text.indexOf(quote); from !== -1; from = text.indexOf(quote, from + 1)) {
      places.push({ start: from, end: from + quote.length });
      if (places.length >= 100) break;
    }
    const isFree = (span: Span) => this.withoutUsed(paragraph, span).length > 0;
    return places.find(isFree) ?? places[0] ?? null;
  }

  /** 引用时漏掉的标点补回来，否则存下的台词会少一个句号。 */
  private withPunctuation(text: string, { start, end }: Span): Span | null {
    const before = /[…—]+$/.exec(text.slice(0, start))?.[0].length ?? 0;
    const after = /^[，。！？；、：…—～,.!?;~]+/.exec(text.slice(end))?.[0].length ?? 0;
    return trimSpan(text, { start: start - before, end: end + after });
  }

  /** 去掉已经是别的台词的部分。 */
  private withoutUsed(paragraph: number, span: Span): Span[] {
    const text = this.source.paragraphs[paragraph - 1] ?? '';
    const used = linesOf(this.content)
      .filter((line) => line.paragraph === paragraph)
      .sort(comparePlaces);
    return without([span], used).flatMap((one) =>
      hasWord(text.slice(one.start, one.end)) ? (trimSpan(text, one) ?? []) : [],
    );
  }

  // ---- 有没有遗漏 ----

  private checkMissing() {
    const { source, content, problems } = this;
    const uncovered = uncoveredParagraphs(source, content);
    this.missing = uncovered.length;
    for (const number of uncovered) {
      problems.push(
        `第 ${number} 段没有放进任何镜头，也没有写进 withoutShot：“${excerpt(source.paragraphs[number - 1] ?? '')}”`,
      );
    }
  }

  private checkOrder() {
    let previous: DraftLine | null = null;
    for (const line of linesOf(this.content)) {
      if (previous && comparePlaces(previous, line) > 0) {
        const text = excerpt(lineText(this.source, line));
        this.problems.push(`第 ${line.paragraph} 段的台词“${text}”，先后和原文不同`);
      }
      previous = line;
    }
  }

  /** 和原文对不上的地方，用和界面一样的核对。 */
  private checkAgainstSource() {
    const issues = checkBreakdown({
      source: this.source,
      content: this.content,
      known: { characters: [], locations: [] },
      limits: SEGMENT_LIMITS,
    });
    for (const { code, title, detail } of issues) {
      const advice = ADVICE[code];
      if (advice === undefined) continue;
      if (code === 'missing_line' || code === 'possible_line') this.missing += 1;
      this.problems.push(`${title}${detail}。${advice}`);
    }
  }
}

/** 重问时告诉模型怎么改。没有列出来的问题只问主人。 */
const ADVICE: Partial<Record<IssueCode, string>> = {
  missing_line: '先确认是不是漏了，漏了就放进 lines；确实没有人说的，才把这一段写进 notDialogue',
  possible_line: '先确认是不是漏了，漏了就放进 lines；确实没有人说的，才把这一段写进 notDialogue',
  aside_in_line: '括号里的动作和语气不要写进 quote',
  speaker_differs: '请核对 speaker',
  location_differs: '请核对 location',
  scene_spans_headings: '请核对是不是分成几场',
  shot_order: '请按原文的先后排列',
  absent_in_action: '出场的人都要写进 cast',
};

/** 写进错误说明的值，不能太长。 */
const describe = (value: unknown) => excerpt(JSON.stringify(value) ?? '空的');

/** 引用时带上了说话的人的称呼（“阿梅：”），或者外面的引号，不念出来。 */
function withoutLabel(text: string, span: Span, speaker: DraftCharacter | null): Span {
  const words = text.slice(span.start, span.end);
  const colon = /^[^：:]{1,40}[：:]\s*/.exec(words)?.[0].length ?? 0;
  const label = labelBefore(text, span.start, span.start + colon)?.label ?? '';
  const isLabel = label !== '' && speaker !== null && namesOf(speaker).includes(label);
  const start = isLabel ? span.start + colon : span.start;
  const isQuoted = /^(?:“[^“”]*”|「[^「」]*」|『[^『』]*』|"[^"]*")$/.test(
    text.slice(start, span.end),
  );
  return isQuoted ? { start: start + 1, end: span.end - 1 } : { start, end: span.end };
}
