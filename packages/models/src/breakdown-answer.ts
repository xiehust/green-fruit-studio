import {
  ALIAS_SEPARATORS,
  ALIASES_MAX,
  addCharacter,
  addLine,
  type BreakdownContent,
  CAMERA_MOVE_LABELS,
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
  isNarrator,
  isPronoun,
  LINE_TONE_MAX_LENGTH,
  linesOf,
  lineText,
  needsShot,
  newId,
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
  unplacedSpeech,
} from '@green-fruit/shared';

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
const HAS_WORD = /[\p{L}\p{N}]/u;

class AnswerReader {
  readonly source: ScriptSource;
  readonly content: BreakdownContent;
  readonly problems: string[] = [];
  missing = 0;

  constructor(source: ScriptSource, title: string) {
    this.source = source;
    this.content = {
      title,
      nextId: 1,
      scenes: [],
      characters: [],
      props: [],
      skipped: [],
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
      shot.durationMs = suggestDurationMs(this.source, shot);
    }
    this.checkMissing(numbersIn(answer.withoutShot), numbersIn(answer.notDialogue));
    this.checkOrder();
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
    if (!this.isInScript(name) && !isNarrator(name)) {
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

    for (const number of asList(fields.paragraphs)) {
      const info = this.infoOf(number);
      if (!info) {
        this.problems.push(`${where}的 paragraphs 里有 ${describe(number)}，原文没有这一段`);
      } else if (needsShot(info) && !shot.paragraphs.includes(number as number)) {
        shot.paragraphs.push(number as number);
      }
    }
    shot.paragraphs.sort((a, b) => a - b);
    for (const line of asList(fields.lines)) this.readLine(shot, asFields(line), where);
    for (const value of asList(fields.cast)) {
      const character = this.person(value, `${where}的 cast `);
      if (!character || isNarrator(character.name) || shot.cast.includes(character.id)) continue;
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

  /** 一个镜头的台词太多，存不下。按上限分开，内容不变。 */
  private splitCrowded(shots: DraftShot[], shot: DraftShot) {
    while (shot.lines.length > SHOT_LINES_MAX && shotsOf(this.content).length < DRAFT_SHOTS_MAX) {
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

  private infoOf(number: unknown) {
    return Number.isInteger(number) ? this.source.infos[(number as number) - 1] : undefined;
  }

  // ---- 台词 ----

  private readLine(shot: DraftShot, fields: Fields, shotWhere: string) {
    const info = this.infoOf(fields.paragraph);
    if (!info) {
      this.problems.push(
        `${shotWhere}的台词写的是 ${describe(fields.paragraph)} 段，原文没有这一段`,
      );
      return;
    }
    const paragraph = fields.paragraph as number;
    const text = this.source.paragraphs[paragraph - 1] ?? '';
    const where = `${shotWhere}、第 ${paragraph} 段的台词`;
    const found = this.findSpans(paragraph, fields.quote, where);
    if (!found) return;
    const spans = found
      .flatMap((span) => this.withoutUsed(paragraph, span))
      .flatMap((span) => splitLongSpan(text, span));
    if (spans.length === 0) {
      this.problems.push(`${where}已经用过了，每句只能放一次`);
      return;
    }
    const speaker = this.speakerOf(paragraph, fields.speaker, where);
    const characterId = speaker?.id ?? null;
    const tone = asText(fields.tone, LINE_TONE_MAX_LENGTH);
    for (const span of spans) {
      const speech = info.speech.find((one) => one.start < span.end && span.start < one.end);
      addLine(this.content, shot, {
        paragraph,
        ...span,
        characterId,
        // 原文写明的语气优先。
        tone: speech?.tone || tone,
        offscreen:
          info.offscreen || fields.offscreen === true || (!!speaker && isNarrator(speaker.name)),
      });
    }
  }

  /** 模型引用的是原文的哪几个字。逐字找不到就不接受，不猜。 */
  private findSpans(paragraph: number, value: unknown, where: string): Span[] | null {
    const text = this.source.paragraphs[paragraph - 1] ?? '';
    const { speech = [], quotes = [] } = this.source.infos[paragraph - 1] ?? {};
    const quote = typeof value === 'string' ? value.trim() : '';
    if (quote === '') {
      if (speech.length > 0) return speech;
      const [only, ...others] = quotes;
      if (only && others.length === 0) return [only];
      this.problems.push(`${where}要用 quote 写明是哪几个字，它不是“角色：台词”`);
      return null;
    }
    const at = this.locate(paragraph, quote);
    if (!at) {
      this.problems.push(
        `${where}“${excerpt(quote)}”，在这一段里找不到一模一样的。原文是“${excerpt(text)}”`,
      );
      return null;
    }
    // 引用里带上了称呼、引号或者旁边的叙述时，只留下真正说出来的部分。
    const spoken = [...speech, ...quotes];
    const inside = spoken.flatMap((one) => {
      const start = Math.max(one.start, at.start);
      const end = Math.min(one.end, at.end);
      return start < end ? this.withPunctuation(text, one, { start, end }) : [];
    });
    if (inside.length > 0) return inside;
    const bare = trimSpan(text, at);
    if (bare && HAS_WORD.test(text.slice(bare.start, bare.end)) && speech.length === 0) {
      return [bare];
    }
    this.problems.push(`${where}“${excerpt(quote)}”不是说出来的话`);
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
  private withPunctuation(text: string, whole: Span, { start, end }: Span): Span[] {
    const before = text.slice(whole.start, start);
    const after = /^[^\p{L}\p{N}]*/u.exec(text.slice(end, whole.end))?.[0] ?? '';
    const span = trimSpan(text, {
      start: HAS_WORD.test(before) ? start : whole.start,
      end: end + after.length,
    });
    return span && HAS_WORD.test(text.slice(span.start, span.end)) ? [span] : [];
  }

  /** 去掉已经是别的台词的部分。 */
  private withoutUsed(paragraph: number, span: Span): Span[] {
    const text = this.source.paragraphs[paragraph - 1] ?? '';
    const used = linesOf(this.content)
      .filter((line) => line.paragraph === paragraph)
      .sort(comparePlaces);
    const left: Span[] = [];
    let { start } = span;
    for (const line of [...used, { start: span.end, end: span.end }]) {
      const piece = trimSpan(text, { start, end: Math.max(start, Math.min(line.start, span.end)) });
      if (piece && HAS_WORD.test(text.slice(piece.start, piece.end))) left.push(piece);
      start = Math.max(start, line.end);
    }
    return left;
  }

  private speakerOf(paragraph: number, value: unknown, where: string): DraftCharacter | null {
    const written = this.source.infos[paragraph - 1]?.speaker;
    if (!written) return this.person(value, `${where}，speaker `);
    // 原文写明了是谁说的，以原文为准。
    const known = findByName(this.content, written);
    const answered = findByName(this.content, asText(value, SETTING_NAME_MAX_LENGTH));
    if (!known && answered) {
      this.suspect(answered, written);
      return findByName(this.content, written) ?? this.create(written);
    }
    if (known && answered && known !== answered) {
      this.problems.push(`${where}，原文写明是${written}说的，不是${answered.name}`);
    }
    return known ?? this.create(written);
  }

  // ---- 有没有遗漏 ----

  private checkMissing(withoutShot: Set<number>, notDialogue: Set<number>) {
    const { source, content, problems } = this;
    const textOf = (number: number) => source.paragraphs[number - 1] ?? '';
    const uncovered = uncoveredParagraphs(source, content);
    this.missing = uncovered.length;
    for (const number of uncovered.filter((one) => !withoutShot.has(one))) {
      problems.push(
        `第 ${number} 段没有放进任何镜头，也没有写进 withoutShot：“${excerpt(textOf(number))}”`,
      );
    }
    const covered = new Set(shotsOf(content).flatMap((shot) => shot.paragraphs));
    for (const [index, { quotes }] of source.infos.entries()) {
      const number = index + 1;
      const say = (span: Span) => `“${excerpt(textOf(number).slice(span.start, span.end))}”`;
      const speech = unplacedSpeech(source, content, number);
      this.missing += speech.length;
      if (notDialogue.has(number) || !covered.has(number)) continue;
      for (const span of speech) problems.push(`第 ${number} 段的台词${say(span)}没有镜头念`);
      for (const span of quotes) {
        if (linesOf(content).some((line) => line.paragraph === number && overlaps(line, span))) {
          continue;
        }
        problems.push(`第 ${number} 段引号里的${say(span)}没有放进 lines，也没有写进 notDialogue`);
      }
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
}

const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
const numbersIn = (value: unknown) =>
  new Set(asList(value).filter((one): one is number => Number.isInteger(one)));

/** 写进错误说明的值，不能太长。 */
const describe = (value: unknown) => excerpt(JSON.stringify(value) ?? '空的');
