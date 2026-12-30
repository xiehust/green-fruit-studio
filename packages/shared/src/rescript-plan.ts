import { sceneTimeOf, suggestDurationMs } from './breakdown.ts';
import { saysOffscreen, splitLongSpan } from './breakdown-edit.ts';
import type {
  ActionChange,
  ActionEdit,
  AddedChange,
  LineWords,
  MovedChange,
  OwnShot,
  OwnShots,
  RescriptChange,
  RescriptChoice,
  RescriptInput,
  RescriptPlan,
  RescriptProblem,
  RescriptScene,
  RescriptShot,
  ShotPlace,
  Unaffected,
} from './rescript.ts';
import { editAction } from './rescript-action.ts';
import { isBeside, SpeakerNames } from './rescript-names.ts';
import { isHeading, mapScenes, type PlacedShot, type SceneMap } from './rescript-scenes.ts';
import {
  looseSpeech,
  type Paragraph,
  type Placed,
  type PlacedLine,
  placeLines,
} from './rescript-speech.ts';
import { readHeadingParts, readStandardHeading } from './scene-heading.ts';
import {
  asidesIn,
  hasWord,
  labelBefore,
  mentionFinder,
  nameFinder,
  type ParagraphShape,
  parseEpisodeHeading,
  possibleSpeech,
  readSource,
  type ScriptSource,
  type Span,
  type SpokenSpan,
  trimSpan,
  without,
} from './script.ts';
import {
  align,
  diffParagraphs,
  diffText,
  type ParagraphPair,
  spanMapper,
  withoutSpaces,
} from './script-diff.ts';
import { SHOT_ACTION_MAX_LENGTH } from './shot-texts.ts';
import {
  LINE_TEXT_MAX_LENGTH,
  LINE_TONE_MAX_LENGTH,
  SHOT_CAST_MAX,
  SHOT_LINES_MAX,
} from './shots.ts';

/** 一个镜头和一段原文的对应，以及换剧本之后变成什么。 */
export interface Part {
  shotId: string;
  /** 旧剧本的第几段。以前保留下来、现在的剧本里早就没有的为 null。 */
  old: number | null;
  /** 新剧本的第几段。没有了为 null。 */
  next: number | null;
  /** 镜头现在照着的原文。以前选过“保持原样”时，和旧剧本里的不同。 */
  text: string;
  lines: (Span & { lineId: string })[];
  /** 这些台词在新的一段里的位置。没有了的不在里面。 */
  places: Map<string, Span>;
  /** 换回来了，镜头本来就对得上。 */
  isRestored: boolean;
  /** 由哪几处决定。 */
  keys: string[];
}
export interface Planned extends RescriptPlan {
  parts: Part[];
  /** 每一处新加的台词在新剧本的哪里。 */
  addedLines: Map<string, Span & { paragraph: number }>;
  /** 旧剧本里没有做成镜头的段落。 */
  omitted: number[];
  /** 有出处的镜头在新剧本的第几段，按新的先后。 */
  placed: PlacedShot[];
  /** 标题删掉了的场。里面的镜头都走了之后，这一场也去掉。 */
  homeless: ReadonlySet<string>;
}

type ChangeOf<K extends RescriptChange['kind']> = Extract<RescriptChange, { kind: K }>;
const ALL: RescriptChoice[] = ['follow', 'keep', 'own'];
const NOT_FOLLOW: RescriptChoice[] = ['keep', 'own'];
const same = (a: string, b: string) => withoutSpaces(a) === withoutSpaces(b);

/** 比较新旧剧本，列出要决定的每一处。没有动过的镜头不会出现在里面。 */
export function planRescript(input: RescriptInput): RescriptPlan {
  const { rows, changes, unaffected } = compareScripts(input);
  return { rows, changes, unaffected };
}

/** 比 planRescript 多了照着改要用的。接着要 applyRescript 时传给它，不用再比一遍。 */
export function compareScripts(input: RescriptInput): Planned {
  return new Comparison(input).run();
}

class Comparison {
  readonly input: RescriptInput;
  readonly old: string[];
  readonly next: string[];
  /** 新剧本。 */
  readonly source: ScriptSource;
  readonly shots: RescriptShot[];
  readonly sceneOf = new Map<string, RescriptScene>();
  /** 旧的第几段对上哪一段。 */
  readonly pairOf: Map<number, ParagraphPair>;
  readonly pairByNext: Map<number, ParagraphPair>;
  readonly pairs: ParagraphPair[];
  added: number[];
  readonly deleted: number[];
  readonly parts: Part[] = [];
  readonly partsByOld = new Map<number, Part[]>();
  readonly partsByNext = new Map<number, Part[]>();
  readonly partsByShot = new Map<string, Part[]>();
  readonly shotById: Map<string, RescriptShot>;
  /** 镜头现在排第几。 */
  readonly orderOf: Map<string, number>;
  readonly mappers = new Map<string, ReturnType<typeof spanMapper>>();
  placed: PlacedShot[] = [];
  scenes!: SceneMap;
  /** 新的一场的标题在第几段，后面已有的哪些镜头要挪进去。 */
  readonly joins = new Map<number, PlacedShot[]>();
  /** 几段到了不同的场的镜头。 */
  readonly torn = new Set<string>();
  /** 一段里的先后变了的镜头。 */
  readonly reordered = new Map<string, { old: number; next: number }>();
  readonly changes: RescriptChange[] = [];
  readonly unaffected: Unaffected[] = [];
  readonly addedLines: Planned['addedLines'] = new Map();
  readonly people: Map<string, string>;
  readonly names: SpeakerNames;
  readonly omitted: ReadonlySet<string>;

  constructor(input: RescriptInput) {
    this.input = input;
    this.old = input.old.paragraphs;
    this.next = input.next.paragraphs;
    this.source = readSource(this.next);
    this.shots = input.episode.scenes.flatMap((scene) => scene.shots);
    for (const scene of input.episode.scenes) {
      for (const shot of scene.shots) this.sceneOf.set(shot.id, scene);
    }
    this.shotById = new Map(this.shots.map((shot) => [shot.id, shot]));
    this.orderOf = new Map(this.shots.map((shot, index) => [shot.id, index]));
    const kept = this.shots.flatMap((shot) => shot.source?.former ?? []);
    const { pairs, added, deleted } = diffParagraphs(this.old, this.next, {
      former: new Map(
        kept.flatMap(({ paragraph, text }) => (paragraph === null ? [] : [[paragraph, text]])),
      ),
      gone: kept.flatMap(({ paragraph, text }) => (paragraph === null ? text : [])),
    });
    this.pairs = pairs;
    this.pairOf = new Map(pairs.map((pair) => [pair.old, pair]));
    this.pairByNext = new Map(pairs.map((pair) => [pair.next, pair]));
    this.added = added;
    this.deleted = deleted;
    this.omitted = new Set(input.omitted.map(withoutSpaces));
    // 现在的称呼优先于改名之前的。
    this.people = new Map([
      ...input.written.map(({ name, characterId }) => [name, characterId] as const),
      ...input.known.characters.flatMap(({ id, name, aliases }) =>
        [...aliases, name].map((one) => [one, id] as const),
      ),
    ]);
    this.names = new SpeakerNames(nameFinder(this.people.keys()));
  }

  run(): Planned {
    this.readParts();
    this.readScenes();
    this.compareTitle();
    this.compareReplaced();
    this.compareEdited();
    this.compareDeleted();
    this.compareUnfilmed();
    this.compareOrder();
    this.readAdded();
    this.listRest();
    this.changes.sort((a, b) => this.placeOf(a) - this.placeOf(b));
    const { parts, changes, unaffected, addedLines, placed } = this;
    const omitted = this.old.flatMap((_, index) =>
      this.partsOf(index + 1).length === 0 ? index + 1 : [],
    );
    const { homeless } = this.scenes;
    const rows = this.toRows();
    return { rows, parts, changes, unaffected, addedLines, omitted, placed, homeless };
  }

  private isOmitted = (next: number) => this.omitted.has(withoutSpaces(this.textOf(next)));
  private textOf(next: number) {
    return this.next[next - 1] ?? '';
  }
  private shapeOf(next: number): ParagraphShape {
    return this.source.shapes[next - 1] ?? { colons: [], quotes: [], asides: [] };
  }
  private shot(id: string): RescriptShot {
    const shot = this.shotById.get(id);
    if (!shot) throw new Error('没有这个镜头');
    return shot;
  }

  /** 列出来的先后：跟着新剧本，删掉的跟在它前面那一段的后面。 */
  private placeOf({ kind, next, old }: RescriptChange): number {
    if (kind === 'title') return -1;
    const [first] = next;
    if (first !== undefined) return first;
    return this.nextBefore(old[0] ?? 0) + 0.5;
  }
  /** 旧的这一段之前，最近一段还在的，到了新的第几段。 */
  private nextBefore(old: number): number {
    for (let at = old - 1; at > 0; at -= 1) {
      const pair = this.pairOf.get(at);
      if (pair && !pair.moved) return pair.next;
    }
    return 0;
  }

  private toRows(): RescriptPlan['rows'] {
    const rows: RescriptPlan['rows'] = this.next.map((text, index) => {
      const pair = this.pairByNext.get(index + 1);
      return {
        old: pair?.old ?? null,
        next: index + 1,
        kind: pair ? (pair.same ? 'same' : 'edited') : 'added',
        moved: pair?.moved ?? false,
        pieces: pair && !pair.same ? diffText(this.old[pair.old - 1] ?? '', text) : null,
      };
    });
    const gone = Map.groupBy(this.deleted, (old) => this.nextBefore(old));
    const toGone = (at: number): RescriptPlan['rows'] =>
      (gone.get(at) ?? []).map((old) => ({
        old,
        next: null,
        kind: 'deleted',
        moved: false,
        pieces: null,
      }));
    return [...toGone(0), ...rows.flatMap((row) => [row, ...toGone(row.next ?? 0)])];
  }

  // ---- 镜头对应的段落 ----

  private readParts() {
    const free = new Map(this.added.map((next) => [next, withoutSpaces(this.textOf(next))]));
    const relinked = new Set<number>();
    for (const { id: shotId, source } of this.shots) {
      if (!source) continue;
      for (const old of source.paragraphs) {
        const former = source.former.find((one) => one.paragraph === old);
        const text = former?.text ?? this.old[old - 1] ?? '';
        const lines = (former?.lines ?? source.lines.filter((line) => line.paragraph === old))
          .map(({ lineId, start, end }) => ({ lineId, start, end }))
          .sort((a, b) => a.start - b.start);
        const pair = this.pairOf.get(old);
        const next = pair?.next ?? null;
        const isRestored =
          former !== undefined && next !== null && !pair?.same && same(text, this.textOf(next));
        this.addPart({ shotId, old, next, text, lines, isRestored });
      }
      // 以前删掉、但是留着镜头的，现在又有了。
      for (const { paragraph, text, lines } of source.former) {
        if (paragraph !== null) continue;
        const next = [...free].find(([, words]) => words === withoutSpaces(text))?.[0] ?? null;
        if (next !== null) relinked.add(next);
        this.addPart({ shotId, old: null, next, text, lines, isRestored: next !== null });
      }
    }
    for (const next of relinked) this.unaffected.push({ old: null, next, reason: 'already' });
    this.added = this.added.filter((next) => !relinked.has(next));
  }

  private addPart(part: Omit<Part, 'places' | 'keys'>) {
    const { next, text, lines } = part;
    const words = next === null ? null : this.textOf(next);
    const places = new Map<string, Span>();
    if (words !== null && lines.length > 0) {
      const spans = words === text ? lines : this.mapperOf(text, words)(lines);
      for (const [index, line] of lines.entries()) {
        const span = spans[index];
        if (span) places.set(line.lineId, { start: span.start, end: span.end });
      }
    }
    const added: Part = { ...part, places, keys: [] };
    this.parts.push(added);
    const put = <K>(map: Map<K, Part[]>, key: K) => {
      const own = map.get(key);
      if (own) own.push(added);
      else map.set(key, [added]);
    };
    if (part.old !== null) put(this.partsByOld, part.old);
    if (next !== null) put(this.partsByNext, next);
    put(this.partsByShot, part.shotId);
  }

  /** 一段拆给了很多镜头时，不用每个镜头都逐字比一遍。 */
  private mapperOf(text: string, words: string) {
    const key = `${text}\0${words}`;
    const mapper = this.mappers.get(key) ?? spanMapper(text, words);
    this.mappers.set(key, mapper);
    return mapper;
  }

  private partsOf = (old: number): readonly Part[] => this.partsByOld.get(old) ?? [];
  private partsOfShot = (shotId: string): readonly Part[] => this.partsByShot.get(shotId) ?? [];

  // ---- 标题和场 ----

  private readScenes() {
    const filmed = new Map<number, RescriptScene>();
    for (const [old, [part]] of this.partsByOld) {
      const scene = part && this.sceneOf.get(part.shotId);
      if (scene) filmed.set(old, scene);
    }
    const firstOf = new Map<string, number>();
    for (const shot of this.shots) {
      const own = this.partsOfShot(shot.id);
      const numbers = own.flatMap((part) => part.old ?? []);
      if (numbers.length > 0) firstOf.set(shot.id, Math.min(...numbers));
      const [first] = own
        .filter((part) => part.next !== null)
        .sort((a, b) => (a.next ?? 0) - (b.next ?? 0));
      const scene = this.sceneOf.get(shot.id);
      if (first?.next && scene) {
        this.placed.push({ shotId: shot.id, scene, old: first.old, next: first.next });
      }
    }
    this.placed.sort((a, b) => a.next - b.next);
    this.scenes = mapScenes({
      old: this.old,
      next: this.next,
      scenes: this.input.episode.scenes,
      filmed,
      firstOf,
      placed: this.placed,
      isFilmed: (next) => this.partsByNext.has(next),
      nextOf: (old) => this.pairOf.get(old)?.next ?? null,
    });
    // 一个镜头的几段到了不同的场，整个挪过去也不对，程序不替主人挪。
    const { headingBefore } = this.scenes;
    for (const [shotId, own] of this.partsByShot) {
      const headings = new Set(own.flatMap(({ next }) => (next ? headingBefore(next) : [])));
      const wasOne = this.scenes.wasTogether(own.flatMap((part) => part.old ?? []));
      if (headings.size > 1 && wasOne) this.torn.add(shotId);
    }
    this.scenes.strays = this.scenes.strays.filter(({ shot }) => !this.torn.has(shot.shotId));
    for (const { shot, heading, home } of this.scenes.strays) {
      if (home !== 'new') continue;
      this.joins.set(heading, [...(this.joins.get(heading) ?? []), shot]);
    }
  }

  /** 标题整个换掉了，场里的镜头还是那些：问地点和时间，不当成新的一场。 */
  private compareReplaced() {
    for (const { scene, old, next } of this.scenes.replaced) {
      this.compareScene(scene, old, next);
      this.added = this.added.filter((one) => one !== next);
    }
  }

  private add<T extends RescriptChange>(change: T, parts: readonly Part[] = []): T {
    this.changes.push(change);
    for (const part of parts) part.keys.push(change.key);
    return change;
  }

  // ---- 集名 ----

  private compareTitle() {
    const { old, next, episode } = this.input;
    if (old.title === next.title || episode.title === next.title) return;
    this.add({
      kind: 'title',
      key: 'title',
      old: [],
      next: [],
      choices: ALL,
      // 新剧本里没有写集名，多半不是要去掉它。
      preset: next.title === '' ? 'keep' : null,
      problems: [],
      before: episode.title,
      after: next.title,
    });
  }

  // ---- 改了字 ----

  private compareEdited() {
    for (const pair of this.pairs) {
      const { old, next } = pair;
      const parts = this.partsOf(old);
      if (parts.length === 0) continue;
      if (pair.same) continue;
      const restored = parts.filter((part) => part.isRestored);
      const rest = parts.filter((part) => !part.isRestored);
      const before = this.changes.length;
      const removed = this.unaffected.length;
      // 有的镜头照着更早的原文，和别的分开比。
      for (const group of Map.groupBy(rest, (part) => part.text).values()) {
        this.compareParagraph(old, next, group);
      }
      if (this.changes.length > before || this.unaffected.length > removed) continue;
      const isDone = restored.length > 0 || this.isAlready(rest, next);
      const [was, now] = [wordsOf(this.old[old - 1] ?? ''), wordsOf(this.textOf(next))];
      const isShuffled = [...was].sort().join('') === [...now].sort().join('');
      if (isShuffled && was !== now && this.wasReordered(old)) continue;
      this.unaffected.push({
        old,
        next,
        reason:
          was === now ? 'marks' : isDone ? 'already' : isShuffled ? 'inside_shot' : 'unspoken',
      });
    }
    for (const [shotId, { old, next }] of this.reordered) {
      const shot = this.shot(shotId);
      const own = this.partsOfShot(shotId).filter((part) => part.next !== null);
      if (this.askLineOrder(shot, own, [old], [next])) continue;
      this.unaffected.push({ old, next, reason: 'inside_shot' });
    }
  }
  private wasReordered = (old: number) =>
    [...this.reordered.values()].some((one) => one.old === old);

  /** 台词都已经和新的一样，例如主人先在镜头里改过了。 */
  private isAlready(parts: readonly Part[], next: number): boolean {
    const lines = parts.flatMap(({ shotId, places }) =>
      this.shot(shotId).lines.flatMap((line) => {
        const span = places.get(line.id);
        return span ? [[line.text, this.textOf(next).slice(span.start, span.end)] as const] : [];
      }),
    );
    return lines.length > 0 && lines.every(([a, b]) => same(a, b));
  }

  private compareParagraph(old: number, next: number, parts: Part[]) {
    const [{ text: before } = { text: '' }] = parts;
    const after = this.textOf(next);
    const owned = parts
      .flatMap((part) => part.lines.map((line) => ({ part, line })))
      .sort((a, b) => a.line.start - b.line.start);
    const lines = owned.map(({ line }) => line);
    const was = this.toParagraph(before, readSource([before]).shapes[0], before, lines);
    const now = this.toParagraph(after, this.shapeOf(next), before, lines);
    const isNamed = (label: string) => this.people.has(label);
    const placed = placeLines(was, now, lines, isNamed);
    if (placed.kind === 'unsure') {
      this.holdParagraph({ old, next, parts, was, now, owned });
      return;
    }
    const { places } = placed;
    const tail = this.readTail(was, now, lines, placed);
    for (const [index, { part, line }] of owned.entries()) {
      const place = places[index];
      if (place) part.places.set(line.lineId, place.span);
      else part.places.delete(line.lineId);
    }
    this.noteOrder(old, next, owned, places);

    const isExact = (label: string | null) => label !== null && this.people.has(label);
    const found = this.findLoose({ was, now, lines, placed, isNamed });
    // 冒号后面、台词之外的字原来就是叙述，改过之后也按叙述比。
    const loose = tail
      ? {
          old: found.old.filter((span) => span.start < tail.old),
          new: found.new.filter((span) => span.start < tail.next),
        }
      : found;
    const oldUnits = toUnits(lines, loose.old);
    const newUnits = toUnits(
      places.map((place) => place?.span ?? null),
      loose.new,
    );
    const oldLeads = this.withHints(was, oldUnits, this.old[old - 2]);
    const newLeads = this.withHints(now, newUnits, this.next[next - 2]);
    const leadAt = (units: readonly Unit[], leads: readonly Lead[], index: number) =>
      leads[units.findIndex((unit) => unit.line === index)];

    const asked = this.changes.length;
    /** 不认识的人，已经问过是谁，不再当作动作问一遍。 */
    const asLabel = new Set<string | null>();
    for (const [index, { part, line }] of owned.entries()) {
      const lead = {
        old: leadAt(oldUnits, oldLeads, index),
        new: leadAt(newUnits, newLeads, index),
      };
      const place = places[index] ?? null;
      const isOpen = place !== null && !isInQuotes(now, place.span);
      const isDoubtful =
        (tail && !tail.isSame) ||
        (isOpen &&
          lines.some((one) => hasMore(before.slice(one.start, one.end), after, place.span)));
      const problems: RescriptProblem[] = isDoubtful ? ['doubtful'] : [];
      const asks = this.compareLine({
        ...{ old, next, part, line, before, after, place, lead, problems },
      });
      if (asks) asLabel.add(lead.new?.own ?? null);
    }

    // 台词之外的字。正好是称呼的不算，它们已经在台词里比过。
    // 删掉一句之后，留在别的话后面的括号不是新加的动作。只记在那一句的语气里的，照着改就会丢，仍然要问。
    const [oldAsides, movedHere] = movedAsides(
      { paragraph: was, units: oldUnits, leads: oldLeads },
      { paragraph: now, units: newUnits, leads: newLeads },
    );
    const isLost = this.lostTones(owned, places, asked);
    const newAsides = movedHere.filter(({ start, end }) => !isLost(after.slice(start, end)));
    const narrationOf = (
      { text, shape }: Paragraph,
      units: readonly Unit[],
      leads: Lead[],
      asides: readonly Span[],
    ) =>
      cut(
        text,
        units
          .flatMap((unit, index) => {
            const lead = leads[index];
            const isLabel = isExact(lead?.own ?? null) || asLabel.has(lead?.own ?? null);
            const start = lead?.start !== undefined && isLabel ? lead.start : unit.start;
            return [...(lead?.asides ?? []), { start, end: unit.end }];
          })
          .map((span) => withQuotes(text, shape, span))
          .concat(asides)
          .sort((a, b) => a.start - b.start),
      );
    const narration = narrationOf(was, oldUnits, oldLeads, oldAsides);
    const isSure = this.askLoose({
      ...{ old, next, parts, now, newUnits, newLeads, asLabel },
      hasNarration: narration !== '',
    });
    const changed = narrationOf(now, newUnits, newLeads, newAsides);
    this.compareNarration({
      old: [old],
      next: [next],
      parts,
      before: narration,
      after: changed,
      isMixed: !isSure || (tail && !tail.isSame) || this.hasSpeech(changed, narration),
    });
  }

  /**
   * 括号里的字，是不是现在记在某一句的语气里，而台词都照新的改之后，镜头里哪里都没有了。本来就没有记下来的
   * 不算，主人早就没有要它。asked 之后列出来的，是这一段的台词怎么改。
   */
  private lostTones(
    owned: readonly { part: Part; line: { lineId: string } }[],
    places: readonly (PlacedLine | null)[],
    asked: number,
  ): (aside: string) => boolean {
    const changed = new Map(
      this.changes
        .slice(asked)
        .flatMap((change) =>
          change.kind === 'line' ? [[change.lineId, change.after.tone] as const] : [],
        ),
    );
    const before: string[] = [];
    const after: string[] = [];
    const tones = new Map<string, string>();
    for (const shot of new Set(owned.map(({ part }) => this.shot(part.shotId)))) {
      after.push(wordsOf(shot.action));
      for (const { id, tone } of shot.lines) tones.set(id, tone);
    }
    for (const [index, { line }] of owned.entries()) {
      const tone = tones.get(line.lineId);
      if (tone === undefined) continue;
      before.push(wordsOf(tone));
      if (places[index]) after.push(wordsOf(changed.get(line.lineId) ?? tone));
    }
    return (aside) => {
      const words = wordsOf(aside);
      const isIn = (one: string) => one.includes(words);
      return words !== '' && before.some(isIn) && !after.some(isIn);
    };
  }

  /** names 是和旧的一段里同样写法的称呼。 */
  private toParagraph(
    text: string,
    shape: ParagraphShape | undefined,
    before: string,
    lines: readonly Span[],
  ): Paragraph {
    const own = shape ?? this.shapeOf(0);
    const source = text === before ? own : (readSource([before]).shapes[0] ?? own);
    const marks = this.names.marksOf(before, source, lines);
    return { text, shape: own, names: this.names.withMarks(text, own, marks) };
  }

  /**
   * 没有认得出的称呼时，紧挨着每句台词、中间没有断开的字里先提到谁：“林晚说，”在前面，“林晚说。”在
   * 后面，或者单独一行写着名字。只用来提醒主人看，不替主人改。
   */
  private withHints(
    paragraph: Paragraph,
    units: readonly Unit[],
    /** 上一段。 */
    above = '',
  ): Lead[] {
    const { text } = paragraph;
    let isHinted = false;
    const leads = leadsOf(paragraph, units);
    return leads.map((lead, index) => {
      const unit = units[index];
      if (lead.own !== null || !unit) {
        isHinted = false;
        return lead;
      }
      const { start, end } = unit;
      const from = units[index - 1]?.end ?? 0;
      // 引号后面的“林晚说。”可能也列成了没有人念的一处，它不是下一句话。
      const following = units.find(
        (one, at) => at > index && (one.line !== null || leads[at]?.own !== null),
      );
      const until = following?.start ?? text.length;
      const rest = /^[”」』"＂\s]{0,9}([^。！？!?…；;“「『"＂\n]*)([。！？!?…；;\n]|$)/.exec(
        text.slice(end, until),
      );
      // 没有引号时，后面的字多半是下一句，或者下一个人的称呼。
      const isClosed = isInQuotes(paragraph, unit) || /^\s?[（(]/.test(text.slice(end, until));
      const isWhole = rest?.[2] !== '' || until === text.length;
      const isAlone = from === 0 && !hasWord(text.slice(0, start));
      const name =
        this.names.first(text.slice(sentenceStart(text, from, start), start)) ??
        (isClosed && isWhole ? this.names.first(rest?.[1] ?? '') : null) ??
        (isAlone ? this.aloneIn(above) : null);
      const hint = (name === null ? null : this.people.get(name)) ?? null;
      // 写了是谁说的，就不再跟着前一个称呼，后面的也一样。
      isHinted ||= hint !== null;
      return isHinted ? { ...lead, label: null, hint } : lead;
    });
  }

  /** 这一段除了符号和括号，只有一个认识的名字。 */
  private aloneIn(text: string): string | null {
    if (text.length > 100) return null;
    const label = text.replace(/[（(][^（）()]*[）)]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
    return this.people.has(label) ? label : null;
  }

  /**
   * 没有写引号的一句话后面还有字，而且原来就是叙述。改过之后还一样，才知道这句话到哪里为止。没有这样的字
   * 时返回 null。
   */
  private readTail(
    was: Paragraph,
    now: Paragraph,
    lines: readonly Span[],
    placed: Placed,
  ): { old: number; next: number; isSame: boolean } | null {
    const last = lines.at(-1);
    if (placed.kind !== 'single' || !last || isInQuotes(was, last)) return null;
    const words = wordsOf(was.text.slice(last.end));
    if (words === '') return null;
    const next = placed.places.at(-1)?.span.end ?? 0;
    return { old: last.end, next, isSame: next > 0 && words === wordsOf(now.text.slice(next)) };
  }

  /** 照着改之前再看一遍结果：多带进来了别的字，或者只剩下几个字。 */
  private isDoubtful(before: string, after: string): boolean {
    const marks = (text: string) => (text.match(/[“”"「」『』＂：:]/g) ?? []).length;
    const [was, now] = [wordsOf(before), wordsOf(after)];
    const names = [...this.people.keys()].filter((name) => name !== '');
    return (
      marks(after) > marks(before) ||
      (isSingleQuoted(after) && !isSingleQuoted(before)) ||
      this.names.countBreaks(after) > this.names.countBreaks(before) ||
      names.some(
        (name) =>
          (now.startsWith(name) && !was.startsWith(name)) ||
          (now.endsWith(name) && !was.endsWith(name)),
      ) ||
      (now.length <= 2 && was.length >= 6)
    );
  }

  /**
   * 一段里不止一处在说话，有一处靠符号定不下来：整段的字都不给“照新的改”。连称呼都一字不差的台词不用问，
   * 只看先后；其余的由主人看着新旧两边自己改。
   */
  private holdParagraph({
    old,
    next,
    parts,
    was,
    now,
    owned,
  }: {
    old: number;
    next: number;
    parts: readonly Part[];
    was: Paragraph;
    now: Paragraph;
    owned: readonly { part: Part; line: Span & { lineId: string } }[];
  }) {
    const leads = leadsOf(
      was,
      owned.map(({ line }) => line),
    );
    const pieces: { old: Span[]; next: Span[] } = { old: [], next: [] };
    const places: (PlacedLine | null)[] = [];
    let isAsked = false;
    for (const [index, { part, line }] of owned.entries()) {
      const lead = leads[index];
      const whole = withQuotes(was.text, was.shape, { start: line.start, end: line.end });
      const from = { start: lead?.start ?? whole.start, end: whole.end };
      pieces.old.push(from);
      const words = was.text.slice(from.start, from.end);
      const at = now.text.indexOf(words);
      const isOnce = (text: string) => text.indexOf(words) === text.lastIndexOf(words);
      const isKept =
        lead?.start !== undefined &&
        at !== -1 &&
        isOnce(now.text) &&
        isOnce(was.text) &&
        isEdge(now.text[at + words.length - 1]);
      if (isKept) {
        pieces.next.push({ start: at, end: at + words.length });
        const start = at + line.start - from.start;
        const span = { start, end: start + line.end - line.start };
        part.places.set(line.lineId, span);
        places.push({ span, problem: null });
        continue;
      }
      places.push(null);
      part.places.delete(line.lineId);
      const shot = this.shot(part.shotId);
      const current = shot.lines.find(({ id }) => id === line.lineId);
      if (!current) {
        this.unaffected.push({ old, next, reason: 'line_removed' });
        continue;
      }
      const { id: lineId, pauseMs, delivery, ...before } = current;
      isAsked = true;
      this.add(
        {
          kind: 'line',
          key: `line:${lineId}`,
          ...{ old: [old], next: [next], shotId: shot.id, lineId, before },
          choices: NOT_FOLLOW,
          preset: null,
          problems: ['mixed'],
          after: { ...before },
          edited: !same(before.text, was.text.slice(line.start, line.end)),
        },
        [part],
      );
    }
    this.noteOrder(old, next, owned, places);
    const narration = cut(was.text, pieces.old.sort(byStart));
    const rest = cut(now.text, pieces.next.sort(byStart));
    const isThere = sentencesOf(narration).every((one) => now.text.includes(bare(one)));
    if (!isThere) {
      isAsked = true;
      this.compareNarration({
        old: [old],
        next: [next],
        parts,
        before: narration,
        after: rest,
        isMixed: true,
      });
    }
    const [part] = parts;
    const more = isAsked || !part || wordsOf(rest) === wordsOf(narration) ? '' : rest;
    if (!part || more === '') return;
    this.add(
      {
        kind: 'line_added',
        key: `words:${part.shotId}:${old}:rest`,
        old: [old],
        next: [next],
        choices: NOT_FOLLOW,
        preset: null,
        problems: ['mixed'],
        shotId: part.shotId,
        paragraph: next,
        after: {
          characterId: '',
          text: more.replace(/\n/g, '').slice(0, LINE_TEXT_MAX_LENGTH).toWellFormed(),
          tone: '',
          offscreen: false,
        },
      },
      [part],
    );
  }

  /** 剩下的叙述里多了引号，或者多了“某人：”，说明台词没有分干净，不能写进动作。 */
  private hasSpeech(after: string, before: string): boolean {
    const quotes = (text: string) => (text.match(/[“”"「」『』＂]/g) ?? []).length;
    const labels = (text: string) =>
      (readSource([text]).shapes[0]?.colons ?? []).filter((colon) =>
        this.people.has(labelBefore(text, 0, colon)?.label ?? ''),
      ).length;
    return (
      quotes(after) > quotes(before) ||
      labels(after) > labels(before) ||
      this.names.countLabels(after) > this.names.countLabels(before)
    );
  }

  /** 一段里几句台词的先后变了，记下来，最后问。这一段拆给了几个镜头时，程序不替主人挪。 */
  private noteOrder(
    old: number,
    next: number,
    owned: readonly { part: Part }[],
    places: readonly (PlacedLine | null)[],
  ) {
    let last: { part: Part; start: number } | null = null;
    for (const [index, { part }] of owned.entries()) {
      const start = places[index]?.span.start;
      if (start === undefined) continue;
      if (last && start < last.start) {
        if (last.part === part) this.reordered.set(part.shotId, { old, next });
        else {
          const key = `within:${part.shotId}:${old}`;
          if (!this.changes.some((change) => change.key === key)) {
            this.addHeld({ key, old: [old], next: [next], shotId: part.shotId, why: 'within' });
          }
        }
      }
      last = { part, start };
    }
  }

  /** 挪了地方，但是程序没有办法替主人挪的，只列出来。 */
  private addHeld({
    key,
    old,
    next,
    shotId,
    why,
  }: Pick<ChangeOf<'moved'>, 'key' | 'old' | 'next'> & {
    shotId: string;
    why: 'partial' | 'within';
  }) {
    this.add({
      kind: 'moved',
      cause: 'moved',
      key,
      old,
      next,
      choices: ['keep'],
      preset: null,
      problems: [why],
      shotIds: [shotId],
      sceneId: null,
      to: this.placeAt(next[0] ?? 1, new Set([shotId])),
      splits: [],
    });
  }

  /** 返回要不要问是谁说的。 */
  private compareLine({
    old,
    next,
    part,
    line,
    before: oldText,
    after: newText,
    place,
    lead,
    problems: extra,
  }: {
    old: number;
    next: number;
    part: Part;
    line: Span & { lineId: string };
    before: string;
    after: string;
    place: PlacedLine | null;
    lead: { old: Lead | undefined; new: Lead | undefined };
    /** 台词改了字时要加上的。 */
    problems: readonly RescriptProblem[];
  }): boolean {
    const shot = this.shot(part.shotId);
    const current = shot.lines.find(({ id }) => id === line.lineId);
    const was = oldText.slice(line.start, line.end);
    const now = place ? newText.slice(place.span.start, place.span.end) : null;
    if (!current) {
      if (now === null || !same(was, now)) {
        this.unaffected.push({ old, next, reason: 'line_removed' });
      }
      return false;
    }
    const { id: lineId, pauseMs, delivery, ...before } = current;
    const base = { old: [old], next: [next], shotId: shot.id, lineId, before };
    if (now === null) {
      this.addLineGone(base, part, null);
      return false;
    }
    const problems: RescriptProblem[] = [];
    const after: LineWords = { ...before };
    if (!same(was, now)) after.text = now;
    if (!same(was, now) && place?.problem) problems.push(place.problem);
    if (now.length > LINE_TEXT_MAX_LENGTH) problems.push('long');
    if (!same(was, now) && this.isDoubtful(was, now)) problems.push('doubtful');
    else if (!same(was, now)) problems.push(...extra);
    // 分不清的不给建议。
    if (problems.includes('mixed')) after.text = before.text;

    const [oldLabel, newLabel] = [lead.old?.label ?? null, lead.new?.label ?? null];
    if (oldLabel !== newLabel) {
      const speaker = newLabel === null ? undefined : this.people.get(newLabel);
      if (speaker) after.characterId = speaker;
      else if (!this.isStill(before.characterId, oldLabel, newLabel)) problems.push('speaker');
      if (newLabel !== null && saysOffscreen(newLabel) !== saysOffscreen(oldLabel ?? '')) {
        after.offscreen = saysOffscreen(newLabel);
      }
    }
    const hint = lead.new?.hint ?? null;
    const isHinted = hint !== null && hint !== lead.old?.hint && hint !== after.characterId;
    if (isHinted && !problems.includes('speaker')) problems.push('speaker');
    const [oldTone, newTone] = [lead.old?.tone ?? '', lead.new?.tone ?? ''];
    if (!same(oldTone, newTone)) {
      if (same(before.tone, oldTone) && newTone.length <= LINE_TONE_MAX_LENGTH) {
        after.tone = newTone;
      } else if (!same(before.tone, newTone)) problems.push('tone');
    }

    const isSame =
      same(after.text, before.text) &&
      after.characterId === before.characterId &&
      after.tone === before.tone &&
      after.offscreen === before.offscreen;
    if (isSame && problems.length === 0) return false;
    // 语气说不准时，台词仍然能照着改，只提醒一句。
    const isBlocked = isSame || problems.some((problem) => problem !== 'tone');
    this.add(
      {
        kind: 'line',
        key: `line:${lineId}`,
        ...base,
        choices: isBlocked ? NOT_FOLLOW : ALL,
        preset: null,
        problems,
        after,
        edited: !same(before.text, was),
      },
      [part],
    );
    return problems.includes('speaker');
  }

  /** 冒号前面的写法变了，但说话的还是他，例如“林晚看着陆沉：”改成“林晚转过身：”。 */
  private isStill(characterId: string, oldLabel: string | null, newLabel: string | null): boolean {
    if (newLabel === null) return true;
    const names = [...this.people].flatMap(([name, id]) => (id === characterId ? name : []));
    const starts = (label: string) => names.some((name) => label.startsWith(name));
    // 原来就写着动作的才这样看。“林晚：”改成“林晚晴：”是另一个人。
    return oldLabel !== null && !names.includes(oldLabel) && starts(oldLabel) && starts(newLabel);
  }

  private addLineGone(
    base: { old: number[]; next: number[]; shotId: string; lineId: string; before: LineWords },
    part: Part,
    preset: RescriptChoice | null,
  ) {
    this.add(
      {
        kind: 'line_gone',
        key: `line:${base.lineId}`,
        ...base,
        choices: ALL,
        preset,
        problems: [],
      },
      [part],
    );
  }

  /** 新旧两边像在说话、没有人念的字。原来就有的 isKnown 为真，不用问。 */
  private findLoose({
    was,
    now,
    lines,
    placed,
    isNamed,
  }: {
    was: Paragraph;
    now: Paragraph;
    lines: readonly Span[];
    placed: Exclude<Placed, { kind: 'unsure' }>;
    isNamed: (label: string) => boolean;
  }): { old: Span[]; new: (Span & { isKnown: boolean })[] } {
    const toSpoken = (span: Span): SpokenSpan => ({ start: span.start, end: span.end, isNamed });
    const spoken = placed.places
      .flatMap((place) => (place ? toSpoken(place.span) : []))
      .sort(byStart);
    const isSure = placed.kind === 'sure';
    // 紧挨在台词前面、正好是一个名字的，写的是谁在说，不是一句话。
    const isSpeaker = ({ text, shape }: Paragraph, own: readonly Span[]) => {
      const beside = (span: Span) =>
        own.some((line) => line.start >= span.end && isBeside(text, shape, span.end, line.start));
      return (span: Span) =>
        this.people.has(wordsOf(text.slice(span.start, span.end))) && beside(span);
    };
    const wasSpeaker = isSpeaker(was, lines);
    const nowSpeaker = isSpeaker(now, spoken);
    const old = looseSpeech(was, lines.map(toSpoken), isSure ? placed.old : null).filter(
      (span) => !wasSpeaker(span),
    );
    // 原来就写着冒号或引号、但没有人说的（“特写：……”），整段都算叙述。
    if (lines.length === 0 && old.length > 0) return { old: [], new: [] };
    const wordsIn = (text: string, span: Span) => withoutSpaces(text.slice(span.start, span.end));
    const known = new Set(old.map((span) => wordsIn(was.text, span)));
    // 原来就是叙述的，一字不差，不当成新加的话。
    const narration = new Set(
      sentencesOf(cut(was.text, [...lines, ...old].sort(byStart))).map((one) => wordsOf(one)),
    );
    const found = looseSpeech(now, spoken, isSure ? placed.next : null).flatMap((span) => {
      if (nowSpeaker(span)) return [];
      const words = now.text.slice(span.start, span.end);
      const isKnown = known.has(wordsIn(now.text, span));
      const isNarration = sentencesOf(words).every((one) => narration.has(wordsOf(one)));
      return !isKnown && isNarration ? [] : [{ ...span, isKnown }];
    });
    return { old, new: found };
  }

  /** 问新加的话是谁说的。返回是不是每一处都认得出来。 */
  private askLoose({
    old,
    next,
    parts,
    now,
    newUnits,
    newLeads,
    asLabel,
    hasNarration,
  }: {
    old: number;
    next: number;
    parts: readonly Part[];
    now: Paragraph;
    newUnits: readonly Unit[];
    newLeads: readonly Lead[];
    asLabel: Set<string | null>;
    /** 原来这一段里有没有叙述。 */
    hasNarration: boolean;
  }): boolean {
    const { text: after, shape } = now;
    let isSure = true;
    let lineId: string | undefined;
    let part = parts[0];
    for (const [index, unit] of newUnits.entries()) {
      const lead = newLeads[index];
      if (unit.line !== null) {
        part = parts.find((one) => [...one.places.values()].some((span) => span.end === unit.end));
        lineId = [...(part?.places ?? [])].find(([, span]) => span.end === unit.end)?.[0];
      }
      if (unit.line !== null || unit.isKnown || !part || !lead) continue;
      const shot = this.shot(part.shotId);
      const like = shot.lines.find((line) => line.id === lineId);
      // 前面没有称呼、又隔着叙述的，说不准还是不是同一个人。
      const previous = newUnits[index - 1];
      const isJoined =
        previous !== undefined &&
        !hasWord(
          cut(
            after.slice(previous.end, unit.start),
            lead.asides.map(({ start, end }) => ({
              start: start - previous.end,
              end: end - previous.end,
            })),
          ),
        );
      const known = lead.label === null ? undefined : this.people.get(lead.label);
      const guess = known ?? lead.hint ?? (lead.label === null ? (like?.characterId ?? '') : '');
      const isSpeakerSure = guess !== '' && lead.hint === null && (lead.own !== null || isJoined);
      const text = after.slice(unit.start, unit.end);
      // 没有写引号的好几句，后面几句可能是改过的叙述。
      const isBlurred = hasNarration && !isInQuotes(now, unit) && sentencesOf(text).length > 1;
      const problems: RescriptProblem[] = [
        ...(isSpeakerSure ? [] : (['speaker'] as const)),
        ...(isBlurred || this.isDoubtful('', text) ? (['doubtful'] as const) : []),
        ...(asidesIn(after, shape, unit) ? (['aside'] as const) : []),
        ...(text.length > LINE_TEXT_MAX_LENGTH ? (['long'] as const) : []),
      ];
      if (problems.length > 0) isSure = false;
      if (lead.own !== null && known === undefined && lead.own.length <= LABEL_MAX) {
        asLabel.add(lead.own);
      }
      const key = `words:${shot.id}:${old}:${unit.start}`;
      this.addedLines.set(key, { start: unit.start, end: unit.end, paragraph: next });
      this.add(
        {
          kind: 'line_added',
          key,
          old: [old],
          next: [next],
          choices: problems.length > 0 ? NOT_FOLLOW : ALL,
          preset: null,
          problems,
          shotId: shot.id,
          paragraph: next,
          after: {
            characterId: guess,
            text,
            tone: lead.tone.length <= LINE_TONE_MAX_LENGTH ? lead.tone : '',
            offscreen: lead.label === null ? (like?.offscreen ?? false) : saysOffscreen(lead.label),
          },
        },
        [part],
      );
    }
    return isSure;
  }

  // ---- 叙述 ----

  private compareNarration({
    old,
    next,
    parts,
    before,
    after,
    preset = null,
    isMixed = false,
  }: {
    old: number[];
    next: number[];
    parts: readonly Part[];
    before: string;
    after: string;
    preset?: RescriptChoice | null;
    isMixed?: boolean;
  }) {
    if (wordsOf(before) === wordsOf(after)) return;
    const sentences = changedSentences(before, after);
    const planned = parts.map((part) => {
      const shot = this.shot(part.shotId);
      const own = shot.source?.action;
      return { part, shot, isOurs: typeof own === 'string' && own === shot.action };
    });
    // 一段拆给了几个镜头时，照抄了这一句的那个镜头要改，别的不用。每一句都要正好在一个镜头里。
    const owners = sentences.map((sentence) =>
      planned.filter(({ shot, isOurs }) => isOurs && findEdits(shot.action, [sentence])),
    );
    const isClear = !isMixed && owners.every((own) => own.length === 1);
    const found = new Set(owners.flat());
    for (const one of isClear || (found.size > 0 && !isMixed) ? found : planned) {
      const { part, shot, isOurs } = one;
      const own = sentences.filter((_, index) => owners[index]?.includes(one));
      const all = isClear ? findEdits(shot.action, own) : null;
      const edits = all && this.withoutOverlap(shot.id, all);
      const key = `action:${shot.id}:${old.join('-')}`;
      const change: ActionChange = {
        kind: 'action',
        key,
        old,
        next,
        choices: edits ? ALL : NOT_FOLLOW,
        preset,
        problems: edits ? [] : [!isOurs ? 'rewritten' : isMixed ? 'mixed' : 'paraphrased'],
        shotId: shot.id,
        before: shot.action,
        after: edits && editAction(shot.action, edits),
        edits,
      };
      this.add(change, [part]);
    }
  }

  /** 和这个镜头别处要换的字重叠时，不能都照着改。 */
  private withoutOverlap(shotId: string, edits: ActionEdit[]): ActionEdit[] | null {
    const others = this.changes.flatMap((one) =>
      one.kind === 'action' && one.shotId === shotId ? (one.edits ?? []) : [],
    );
    const overlaps = edits.some((a) => others.some((b) => a.start < b.end && b.start < a.end));
    return overlaps ? null : edits;
  }

  // ---- 删掉的 ----

  private compareDeleted() {
    for (const shot of this.shots) {
      const parts = this.partsOfShot(shot.id).filter((part) => part.old !== null);
      const gone = parts.filter((part) => part.next === null);
      if (gone.length === 0) continue;
      const old = gone.flatMap((part) => part.old ?? []);
      if (gone.length === parts.length) {
        const restored = this.partsOfShot(shot.id).some((part) => part.isRestored);
        if (restored) {
          for (const one of old) this.unaffected.push({ old: one, next: null, reason: 'already' });
          continue;
        }
        this.add(
          {
            kind: 'shot_gone',
            key: `shot:${shot.id}`,
            old,
            next: [],
            choices: ['follow', 'keep'],
            preset: 'keep',
            problems: [],
            shotId: shot.id,
          },
          gone,
        );
        continue;
      }
      for (const part of gone) this.compareDeletedPart(shot, part);
    }
  }

  /** 还没有列出来的，都是原来就没有做成镜头的。标题删掉之后，镜头没有别的场可去的，写明留在原处。 */
  private listRest() {
    const listed = new Set([
      ...this.changes.flatMap((change) => change.old),
      ...this.unaffected.flatMap((one) => one.old ?? []),
    ]);
    const { oldHeadings, homes, replaced } = this.scenes;
    const isKept = (old: number) => {
      const scene = oldHeadings.get(old);
      return scene && (scene === homes.get(0) || replaced.some((one) => one.scene === scene));
    };
    const asked = new Set(
      this.scenes.strays.flatMap(({ from, home }) => (home === 'new' && from ? from : [])),
    );
    for (const old of this.deleted) {
      if (listed.has(old)) continue;
      const reason = asked.has(old) ? 'heading_asked' : isKept(old) ? 'no_heading' : 'no_shot';
      this.unaffected.push({ old, next: null, reason });
    }
    for (const { old, next, moved } of this.pairs) {
      if (!moved || listed.has(old)) continue;
      this.unaffected.push({ old, next, reason: asked.has(old) ? 'heading_asked' : 'no_shot' });
    }
  }

  private compareDeletedPart(shot: RescriptShot, part: Part) {
    const old = part.old ?? 0;
    const was = this.toParagraph(
      part.text,
      readSource([part.text]).shapes[0],
      part.text,
      part.lines,
    );
    const { shape } = was;
    const leads = leadsOf(was, part.lines);
    for (const { lineId } of part.lines) {
      const current = shot.lines.find(({ id }) => id === lineId);
      if (!current) continue;
      const { id, pauseMs, delivery, ...before } = current;
      this.addLineGone({ old: [old], next: [], shotId: shot.id, lineId: id, before }, part, 'keep');
    }
    const holes = part.lines.map((line, index) => {
      const lead = leads[index];
      const isLabel = lead?.own !== null && lead?.own !== undefined && this.people.has(lead.own);
      const start = isLabel ? (lead?.start ?? line.start) : line.start;
      return withQuotes(part.text, shape, { start, end: line.end });
    });
    const narration = cut(part.text, holes);
    this.compareNarration({
      old: [old],
      next: [],
      parts: [part],
      before: narration,
      after: '',
      preset: 'keep',
    });
  }

  // ---- 没有做成镜头的段落改了字 ----

  private compareUnfilmed() {
    const { oldHeadings, homes, replaced } = this.scenes;
    for (const { old, next, same: isSame } of this.pairs) {
      if (isSame || this.partsOf(old).length > 0) continue;
      if (replaced.some((one) => one.next === next)) continue;
      const [before, after] = [this.old[old - 1] ?? '', this.textOf(next)];
      const scene = oldHeadings.get(old);
      const isNew = homes.get(next) === 'new';
      if (this.joins.has(next)) this.addUnfilmed([old], [next], null);
      else if (this.isOmitted(next)) {
        this.unaffected.push({ old, next, reason: 'no_shot' });
      } else if (parseEpisodeHeading(before) && parseEpisodeHeading(after)) {
        this.unaffected.push({ old, next, reason: 'title' });
      } else if (scene && homes.get(next) === scene) {
        this.compareScene(scene, old, next);
      } else if (isNew && isHeading(before)) {
        // 这一场是空的。
        this.unaffected.push({ old, next, reason: 'no_shot' });
      } else if (wordsOf(before) === wordsOf(after)) {
        this.unaffected.push({ old, next, reason: 'marks' });
      } else {
        this.addUnfilmed([old], [next], 'keep');
      }
    }
  }

  /** 一场的标题改了。old 为 null 时，以前没有给这一场写标题。 */
  private compareScene(scene: RescriptScene, old: number | null, next: number) {
    const [from, to] = [old === null ? '' : (this.old[old - 1] ?? ''), this.textOf(next)];
    const [before, after] = [readStandardHeading(from), readStandardHeading(to)];
    const [loose, target] = [readHeadingParts(from), readHeadingParts(to)];
    const time = sceneTimeOf(target);
    const suggested = {
      location: target.location === loose.location ? scene.location : target.location,
      time: time === sceneTimeOf(loose) ? scene.time : time,
    };
    const isSame = suggested.location === scene.location && suggested.time === scene.time;
    const isAlready = target.location === scene.location && time === scene.time;
    if (isAlready || (isSame && before && after)) {
      if (this.pairByNext.get(next)?.same) return;
      this.unaffected.push({
        old,
        next,
        reason: wordsOf(from) === wordsOf(to) ? 'marks' : 'already',
      });
      return;
    }
    // 主人已经改过的，或者标题认不准的，不能直接照着改。
    const isOurs =
      (suggested.time === scene.time || scene.time === sceneTimeOf(loose)) &&
      (suggested.location === scene.location || scene.location === loose.location);
    const isCertain = before !== null && after !== null && isOurs && !isSame;
    this.add({
      kind: 'scene',
      key: `scene:${scene.id}:${old ?? `new-${next}`}`,
      old: old === null ? [] : [old],
      next: [next],
      choices: isCertain ? ALL : NOT_FOLLOW,
      preset: null,
      problems: isCertain ? [] : ['heading'],
      sceneId: scene.id,
      before: { location: scene.location, time: scene.time },
      after: { ...suggested, location: suggested.location || scene.location },
    });
  }

  // ---- 换了先后 ----

  private compareOrder() {
    const strays = new Map(
      this.scenes.strays.map(({ shot, home }) => [shot.shotId, home] as const),
    );
    const handled = new Set<string>();
    for (const shotId of this.torn) {
      const own = this.partsOfShot(shotId).filter((part) => part.next !== null);
      const old = own.flatMap((part) => part.old ?? []);
      const next = own.flatMap((part) => part.next ?? []);
      this.addHeld({ key: `moved:${shotId}:${old[0]}`, old, next, shotId, why: 'partial' });
      handled.add(shotId);
    }
    const indexOf = new Map(this.placed.map((shot, index) => [shot.shotId, index]));
    /** 和标题一起整场挪动的，和里面的段落。 */
    const together = new Map<RescriptScene, ParagraphPair[]>();
    const sceneAfter = (shot: RescriptShot) => strays.get(shot.id) ?? this.sceneOf.get(shot.id);
    /** 新剧本里中间隔着别的镜头的，不是一起挪的。 */
    const isNext = (a: string, b: string) => (indexOf.get(b) ?? 0) === (indexOf.get(a) ?? 0) + 1;
    for (const block of this.movedBlocks()) {
      const ids = new Set(block.map((pair) => pair.old));
      const inBlock = new Set(
        block.flatMap((pair) => this.partsOf(pair.old).map((part) => part.shotId)),
      );
      const touched = this.shots.filter((shot) => inBlock.has(shot.id));
      const isWhole = (shot: RescriptShot) =>
        this.partsOfShot(shot.id).every((part) => part.next === null || ids.has(part.old ?? 0));
      const whole = new Set(touched.filter(isWhole));
      for (const shot of touched.filter((one) => !whole.has(one) && !this.torn.has(one.id))) {
        if (this.compareInside(shot, block)) handled.add(shot.id);
      }
      const headed = new Set(block.flatMap((pair) => this.scenes.oldHeadings.get(pair.old) ?? []));
      const scenes = [...headed].filter((scene) => {
        const sourced = scene.shots.filter((shot) => shot.source?.paragraphs.length);
        return (
          sourced.length > 0 && sourced.every((shot) => whole.has(shot) && !strays.has(shot.id))
        );
      });
      for (const scene of scenes) {
        const isOwn = (part: Part) => this.sceneOf.get(part.shotId) === scene;
        const own = block.filter((pair) => this.partsOf(pair.old).some(isOwn));
        together.set(scene, own);
        for (const shot of scene.shots) handled.add(shot.id);
      }
      const rest = this.placed.flatMap(({ shotId }) => {
        const shot = this.shot(shotId);
        return whole.has(shot) && !handled.has(shotId) ? shot : [];
      });
      // 挪到不同的场的，分开问。要建新的一场的，和新的标题一起问。
      for (const run of runsOf(
        rest,
        (a, b) => sceneAfter(a) === sceneAfter(b) && isNext(a.id, b.id),
      )) {
        for (const shot of run) handled.add(shot.id);
        const home = run[0] && sceneAfter(run[0]);
        if (home && home !== 'new') this.moveShots(run, home, 'moved');
      }
    }
    this.moveScenes(together, strays);
    // 段落没有挪，但是标题删掉或挪动了的。
    const left = this.scenes.strays.filter(
      ({ shot, home }) => home !== 'new' && !handled.has(shot.shotId),
    );
    const isTogether = (a: Stray, b: Stray) =>
      a.home === b.home && a.shot.scene === b.shot.scene && isNext(a.shot.shotId, b.shot.shotId);
    for (const run of runsOf(left, isTogether)) {
      const [first] = run;
      if (!first || first.home === 'new') continue;
      const { scene } = first.shot;
      const own = new Set(run.map(({ shot }) => shot.shotId));
      // 整场都走了，手工加的也一起走，不留在没有标题的场里。
      const isAll =
        this.scenes.homeless.has(scene.id) &&
        scene.shots.every((shot) => own.has(shot.id) || this.partsOfShot(shot.id).length === 0);
      const shots = isAll ? scene.shots : run.map(({ shot }) => this.shot(shot.shotId));
      this.moveShots(shots, first.home, 'heading', this.headingsOf(run));
    }
  }

  /** 这几个镜头换了场，是因为哪几个标题：删掉的、挪动了的。 */
  private headingsOf(strays: SceneMap['strays']): number[] {
    const found = strays.flatMap(({ from, heading }) => {
      const [was, now] = [from ? this.pairOf.get(from) : undefined, this.pairByNext.get(heading)];
      const isGone = from && (!was || was.moved || !this.scenes.homes.has(was.next));
      return [...(isGone ? [from] : []), ...(now?.moved ? [now.old] : [])];
    });
    return [...new Set(found)];
  }

  /** 一起挪动的几段：在新旧两边都连着，中间没有别的对得上的段落。 */
  private movedBlocks(): ParagraphPair[][] {
    const blocks: ParagraphPair[][] = [];
    const byOld = [...this.pairs].sort((a, b) => a.old - b.old);
    const beforeOld = new Map(byOld.map((pair, index) => [pair, byOld[index - 1]]));
    const returned = this.parts.flatMap(({ old, next }) => (old === null ? (next ?? []) : []));
    for (const [index, pair] of this.pairs.entries()) {
      if (!pair.moved) continue;
      const previous = this.pairs[index - 1];
      const isJoined =
        previous?.moved &&
        beforeOld.get(pair) === previous &&
        !returned.some((next) => next > previous.next && next < pair.next);
      const last = blocks.at(-1);
      if (isJoined && last) last.push(pair);
      else blocks.push([pair]);
    }
    return blocks;
  }

  /** 挪到了同一个镜头的别的段落旁边时，只是台词的先后变了。返回是不是已经列出来了。 */
  private compareInside(shot: RescriptShot, block: readonly ParagraphPair[]): boolean {
    const inBlock = block.filter((pair) =>
      this.partsOf(pair.old).some((part) => part.shotId === shot.id),
    );
    const old = inBlock.map((pair) => pair.old);
    const next = inBlock.map((pair) => pair.next);
    const own = this.partsOfShot(shot.id).filter((part) => part.next !== null);
    const numbers = own.map((part) => part.next ?? 0).sort((a, b) => a - b);
    const isTogether = this.pairs
      .filter((pair) => pair.next > (numbers[0] ?? 0) && pair.next < (numbers.at(-1) ?? 0))
      .every((pair) => numbers.includes(pair.next) || this.partsOf(pair.old).length === 0);
    if (!isTogether) {
      const key = `moved:${shot.id}:${old[0]}`;
      this.addHeld({ key, old, next, shotId: shot.id, why: 'partial' });
      return true;
    }
    if (!this.askLineOrder(shot, own, old, next)) {
      for (const pair of inBlock) {
        this.unaffected.push({ old: pair.old, next: pair.next, reason: 'inside_shot' });
      }
    }
    return false;
  }

  private askLineOrder(shot: RescriptShot, own: readonly Part[], old: number[], next: number[]) {
    const lineIds = sortLines(shot, own);
    if (lineIds.join() === shot.lines.map((line) => line.id).join()) return false;
    const key = `order:${shot.id}`;
    const known = this.changes.find((change) => change.key === key);
    if (known) {
      known.old = [...new Set([...known.old, ...old])];
      known.next = [...new Set([...known.next, ...next])];
      return true;
    }
    this.add(
      {
        kind: 'line_order',
        key,
        old,
        next,
        choices: ['follow', 'keep'],
        preset: null,
        problems: [],
        shotId: shot.id,
        lineIds,
      },
      own.filter((part) => old.includes(part.old ?? 0) && !this.pairOf.get(part.old ?? 0)?.same),
    );
    return true;
  }

  /** 场的先后只看标题。标题挪动了、现在的先后又不对的才问。 */
  private moveScenes(
    together: ReadonlyMap<RescriptScene, readonly ParagraphPair[]>,
    strays: ReadonlyMap<string, unknown>,
  ) {
    const { scenes } = this.input.episode;
    const { homes, replaced } = this.scenes;
    /** 新剧本里有标题的场，按新的先后。 */
    const ordered = new Map<RescriptScene, number>();
    for (const [head, home] of [...homes].sort(([a], [b]) => a - b)) {
      if (home && home !== 'new' && !ordered.has(home)) ordered.set(home, head);
    }
    const isMoved = (head: number) =>
      this.pairByNext.get(head)?.moved || replaced.some((one) => one.next === head);
    for (const [scene, head] of ordered) {
      if (!isMoved(head)) continue;
      const at = scenes.indexOf(scene);
      const isSame = [...ordered].every(
        ([other, place]) => other === scene || place < head === scenes.indexOf(other) < at,
      );
      const heading = this.pairByNext.get(head);
      const own = [...(heading?.moved ? [heading] : []), ...(together.get(scene) ?? [])];
      if (isSame && !together.has(scene)) continue;
      const before = [...ordered].findLast(([, place]) => place < head);
      this.addMove(own, {
        isSame,
        cause: 'moved',
        key: `moved:${scene.id}`,
        shotIds: scene.shots.flatMap((shot) => (strays.has(shot.id) ? [] : shot.id)),
        sceneId: scene.id,
        to: { afterSceneId: before?.[0].id ?? null },
        splits: [],
      });
    }
  }

  /** home：照新剧本在哪一场。没有换场的就是现在的那一场，只看先后。 */
  private moveShots(
    shots: readonly RescriptShot[],
    home: RescriptScene,
    cause: MovedChange['cause'],
    headings: readonly number[] = [],
  ) {
    const ids = new Set(shots.map((shot) => shot.id));
    const own = this.pairs.filter(
      (pair) =>
        headings.includes(pair.old) || this.partsOf(pair.old).some((part) => ids.has(part.shotId)),
    );
    const next = Math.min(
      ...shots.flatMap((shot) => this.partsOfShot(shot.id).flatMap((part) => part.next ?? [])),
    );
    const to = this.placeIn(home, next, ids);
    // 前面的那个也要挪进来或者挪走时，先看留在这一场的。
    const leaving = new Set(this.scenes.strays.map(({ shot }) => shot.shotId));
    const beside = this.placed.findLast(
      (shot) =>
        shot.next < next &&
        !ids.has(shot.shotId) &&
        shot.scene === home &&
        !leaving.has(shot.shotId),
    );
    const order = moveShots(home.shots, shots, beside?.shotId ?? null);
    // 前面的那个自己也要挪时，挨着它不算位置对了。
    const isSettled = !this.pairByNext.get(beside?.next ?? 0)?.moved;
    const splits = shots.filter((shot) =>
      this.shots.some((mate) => mate.segmentId === shot.segmentId && !ids.has(mate.id)),
    );
    this.addMove(own, {
      isSame:
        shots.every((shot) => this.sceneOf.get(shot.id) === home) &&
        ((isSettled && order.every((shot, index) => shot === home.shots[index])) ||
          this.isInOrder(ids)),
      cause,
      key: `moved:${shots[0]?.id}`,
      shotIds: shots.map((shot) => shot.id),
      sceneId: null,
      to,
      splits: splits.map((shot) => shot.id),
      gone: headings.filter((old) => !this.pairOf.has(old)),
    });
  }

  /** 这几个镜头和别的有出处的镜头，现在的先后已经和新剧本一样。 */
  private isInOrder(moving: ReadonlySet<string>): boolean {
    this.current ??= [...this.placed].sort(
      (a, b) => (this.orderOf.get(a.shotId) ?? 0) - (this.orderOf.get(b.shotId) ?? 0),
    );
    // 只看挪动的和没有挪动的之间。
    let [last, lastMoving] = [0, 0];
    for (const { shotId, next } of this.current) {
      if (moving.has(shotId)) {
        if (next < last) return false;
        lastMoving = Math.max(lastMoving, next);
      } else {
        if (next < lastMoving) return false;
        last = Math.max(last, next);
      }
    }
    return true;
  }
  /** 有出处的镜头，按现在的先后。 */
  private current: PlacedShot[] | null = null;

  private addMove(
    pairs: readonly ParagraphPair[],
    {
      isSame,
      gone = [],
      ...change
    }: Pick<MovedChange, 'cause' | 'key' | 'shotIds' | 'sceneId' | 'to' | 'splits'> & {
      isSame: boolean;
      gone?: number[];
    },
  ) {
    if (isSame) {
      for (const { old, next } of pairs) this.unaffected.push({ old, next, reason: 'already' });
      return;
    }
    this.add({
      kind: 'moved',
      old: [...gone, ...pairs.map((pair) => pair.old)],
      next: pairs.map((pair) => pair.next),
      choices: ['follow', 'keep'],
      preset: null,
      problems: [],
      ...change,
    });
  }

  /** 新的这一段对应的最后一个镜头，except 里的不算。 */
  private shotAt(next: number, except: ReadonlySet<string>): string | null {
    let found: string | null = null;
    for (const { shotId } of this.partsByNext.get(next) ?? []) {
      const isLater = (this.orderOf.get(shotId) ?? 0) > (this.orderOf.get(found ?? '') ?? -1);
      if (!except.has(shotId) && isLater) found = shotId;
    }
    return found;
  }

  /** 新的这一段该放在哪个镜头后面：看它前面的段落。前面是场次标题时，放在那一场的最前。 */
  private placeAt(next: number, except: ReadonlySet<string>): ShotPlace | null {
    for (let at = next - 1; at > 0; at -= 1) {
      const after = this.shotAt(at, except);
      const scene = after && this.sceneOf.get(after);
      if (after && scene) return { sceneId: scene.id, after };
      const home = this.scenes.homes.get(at);
      if (home && home !== 'new') return { sceneId: home.id, after: null };
    }
    const [first] = this.input.episode.scenes;
    return first ? { sceneId: first.id, after: null } : null;
  }

  /** 放在这一场的哪里：前面最近的、也在这一场的镜头后面。 */
  private placeIn(scene: RescriptScene, next: number, except: ReadonlySet<string>): ShotPlace {
    const homes = new Map(this.scenes.strays.map(({ shot, home }) => [shot.shotId, home]));
    const before = this.placed.findLast(
      (shot) =>
        shot.next < next &&
        !except.has(shot.shotId) &&
        (homes.get(shot.shotId) ?? shot.scene) === scene,
    );
    return { sceneId: scene.id, after: before?.shotId ?? null };
  }

  // ---- 新加的 ----

  private readAdded() {
    const { homes } = this.scenes;
    // 要建新的一场时，它的标题放在一起问，哪怕标题以前就有、或者以前没有做成镜头。
    const following = new Set(this.added.filter((next) => hasWord(this.textOf(next))));
    const isAsked = (next: number) =>
      homes.get(next) === 'new' &&
      (this.joins.has(next) || (following.has(next + 1) && !this.isOmitted(next + 1)));
    const asked = this.next.flatMap((_, index) => {
      const next = index + 1;
      const isListed = this.changes.some((change) => change.next.includes(next));
      return isAsked(next) && !isListed ? next : [];
    });
    const isKnown = (next: number) => this.isOmitted(next) || !hasWord(this.textOf(next));
    for (const next of this.added.filter((one) => isKnown(one) && !asked.includes(one))) {
      this.unaffected.push({ old: null, next, reason: 'no_shot' });
    }
    const all = [...new Set([...this.added.filter((next) => !isKnown(next)), ...asked])];
    let block: number[] = [];
    const flush = () => {
      if (block.length === 0) return;
      const isTitle = block.every((next) => parseEpisodeHeading(this.textOf(next)));
      const isEmpty = block.every((next) => homes.has(next) && !this.joins.has(next));
      if (isTitle || isEmpty) {
        const reason = isTitle ? 'title' : 'no_shot';
        for (const next of block) this.unaffected.push({ old: null, next, reason });
      } else this.addUnfilmed([], block, null);
      block = [];
    };
    for (const next of all.sort((a, b) => a - b)) {
      if (block.length > 0 && next !== (block.at(-1) ?? 0) + 1) flush();
      block.push(next);
    }
    flush();
  }

  private addUnfilmed(old: number[], next: number[], preset: RescriptChoice | null) {
    const place = this.placeAt(next[0] ?? 1, new Set());
    const heading = next.findLast((one) => this.scenes.homes.has(one));
    const joined = this.joins.get(heading ?? 0) ?? [];
    const draft = draftShots(this.source, this.people, next, place, joined.length > 0);
    // 只有标题时没有要主人写的，标题又认得准，就可以照着建一场。
    const isReady =
      joined.length > 0 &&
      draft.groups.every(({ shots }) => shots.length === 0) &&
      next.every((one) => readStandardHeading(this.textOf(one)) !== null);
    const change: AddedChange = {
      kind: 'added',
      key: old.length > 0 ? `unfilmed:${old[0]}` : `added:${next[0]}-${next.at(-1)}`,
      old: [...old, ...joined.flatMap((shot) => shot.old ?? [])],
      next,
      choices: isReady ? ALL : NOT_FOLLOW,
      preset,
      problems: [],
      place,
      draft,
      joins: joined.map((shot) => shot.shotId),
    };
    this.add(change);
  }
}

// ---- 台词 ----

/** 每句台词前面写了什么。同一个人接着说的，label 和前一句一样。 */
interface Lead {
  /** 冒号前面的写法。前面几句都没有冒号时为 null。 */
  label: string | null;
  /** 只有这一句自己前面有称呼时才有，以及从哪里开始。 */
  own: string | null;
  start: number | undefined;
  /** 括号里的说明，不带括号。 */
  tone: string;
  asides: Span[];
  /** 没有称呼时，紧挨着的字里先提到的人，见 withHints。 */
  hint: string | null;
}

function leadsOf({ text, shape, names }: Paragraph, lines: readonly Span[]): Lead[] {
  let label: string | null = null;
  let from = 0;
  return lines.map((line) => {
    const name = names.findLast((one) => one.start >= from && one.end <= line.start);
    const isOwn = name && isBeside(text, shape, name.end, line.start);
    const own = isOwn ? name : labelBefore(text, from, line.start);
    label = own?.label ?? label;
    const before = shape.asides.filter((one) => one.start >= from && one.end <= line.start);
    // 前面没有称呼、又隔着叙述的，括号是叙述里的。
    const isJoined = isBeside(text, shape, from, line.start);
    const asides = own
      ? before.filter((one) => one.start >= (isOwn ? name.end : own.start))
      : isJoined
        ? before
        : [];
    const tone = asides.map((one) => text.slice(one.start + 1, one.end - 1).trim()).join('，');
    from = line.end;
    return { label, own: own?.label ?? null, start: own?.start, tone, asides, hint: null };
  });
}

/** 一段里的一句台词，或者一处还没有人念的话。 */
interface Unit extends Span {
  /** 第几句台词。不是台词的为 null。 */
  line: number | null;
  isKnown: boolean;
}
const toUnits = (
  lines: readonly (Span | null)[],
  loose: readonly (Span & { isKnown?: boolean })[],
): Unit[] =>
  [
    ...lines.flatMap((span, line) =>
      span ? { start: span.start, end: span.end, line, isKnown: true } : [],
    ),
    ...loose.map((span) => ({ ...span, line: null, isKnown: span.isKnown ?? true })),
  ].sort(byStart);
const byStart = (a: Span, b: Span) => a.start - b.start;

/**
 * 台词旁边的括号，有的跟着后一句算（见 leadsOf），没有后一句时才留在叙述里。所以删掉一句之后，同一个括号
 * 会从跟着台词变成叙述。返回两边这样的括号：另一边也有，只是那时跟着台词。
 */
function movedAsides(old: AsideSide, next: AsideSide): [Span[], Span[]] {
  const [a, b] = [old, next].map((side) => ({
    all: groupAsides(side),
    left: leftAsides(side),
  })) as [GroupedAsides, GroupedAsides];
  const extra = (own: GroupedAsides, other: GroupedAsides) =>
    [...own.left].flatMap(([words, spans]) => {
      const count = spans.length - (other.left.get(words)?.length ?? 0);
      const isThere = (other.all.get(words)?.length ?? 0) >= (own.all.get(words)?.length ?? 0);
      return count > 0 && isThere ? spans.slice(-count) : [];
    });
  return [extra(a, b), extra(b, a)];
}
interface AsideSide {
  paragraph: Paragraph;
  units: readonly Unit[];
  leads: readonly Lead[];
}
interface GroupedAsides {
  all: Map<string, Span[]>;
  left: Map<string, Span[]>;
}
const groupAsides = (
  { paragraph: { text, shape } }: AsideSide,
  asides: readonly Span[] = shape.asides,
) => Map.groupBy(asides, ({ start, end }) => text.slice(start + 1, end - 1).trim());
/** 紧挨着台词、又没有跟着后一句算的。整段只剩括号时也是。只看最近的一句，括号很多时也不慢。 */
function leftAsides(side: AsideSide) {
  const { paragraph, units, leads } = side;
  const { text, shape } = paragraph;
  const taken = new Set(leads.flatMap((lead) => lead.asides.map(({ start }) => start)));
  const isAlone = isBeside(text, shape, 0, text.length);
  const left = shape.asides.filter((aside) => {
    if (taken.has(aside.start)) return false;
    const before = units.findLast(({ end }) => end <= aside.start);
    return isAlone || (before && isBeside(text, shape, before.end, aside.start));
  });
  return groupAsides(side, left);
}

const isInQuotes = ({ shape }: Paragraph, span: Span) =>
  shape.quotes.some((quote) => quote.start <= span.start && span.end <= quote.end);
/** 原来的几句都在，又多了别的：没有写引号，说不准多的是台词还是叙述。 */
function hasMore(before: string, text: string, { start, end }: Span): boolean {
  const [was, now] = [before, text.slice(start, end)].map((one) => sentencesOf(one).map(wordsOf));
  return !!was && !!now && now.length > was.length && was.every((one) => now.includes(one));
}

/** 紧挨着 to 的这半句从哪里开始，不早于 from。中间断开了的，就是 to。从后往前看，不用正则，免得很长时算很久。 */
function sentenceStart(text: string, from: number, to: number): number {
  let at = to;
  while (at > from && /[\s“「『"＂]/.test(text[at - 1] ?? '')) at -= 1;
  while (at > from && !/[。！？!?…；;”」』"＂\n]/.test(text[at - 1] ?? '')) at -= 1;
  return at;
}

/** 整句放在单引号里。程序不认单引号，说不准到哪里为止。 */
const isSingleQuoted = (text: string) => /^\s*[‘']/.test(text);

/** 比这长的，冒号前面多半是一句叙述，不是称呼。 */
const LABEL_MAX = 8;

type Stray = SceneMap['strays'][number];
/** 前后两个连得上的放在一起。 */
function runsOf<T>(all: readonly T[], isJoined: (previous: T, one: T) => boolean): T[][] {
  const runs: T[][] = [];
  for (const [index, one] of all.entries()) {
    const previous = all[index - 1];
    if (previous !== undefined && isJoined(previous, one)) runs.at(-1)?.push(one);
    else runs.push([one]);
  }
  return runs;
}

/** 镜头里的台词，按它们在新剧本里的先后。没有出处的跟着前面那一句。 */
export function sortLines(shot: RescriptShot, parts: readonly Part[]): string[] {
  const places = new Map(
    parts.flatMap(({ next, places: own }) =>
      [...own].map(([lineId, span]) => [lineId, (next ?? 0) * 100_000 + span.start] as const),
    ),
  );
  let last = -1;
  const keyed = shot.lines.map(({ id }, index) => {
    last = places.get(id) ?? last;
    return { id, at: last, index };
  });
  return keyed.sort((a, b) => a.at - b.at || a.index - b.index).map(({ id }) => id);
}

/** 从现在的位置拿出来，放到 after 后面。 */
export function moveShots<T extends { id: string }>(
  target: readonly T[],
  moving: readonly T[],
  after: string | null,
): T[] {
  const rest = target.filter((shot) => !moving.includes(shot));
  const index = after === null ? 0 : rest.findIndex((shot) => shot.id === after) + 1;
  return [...rest.slice(0, index), ...moving, ...rest.slice(index)];
}

// ---- 叙述 ----

/** 去掉这些部分，在原来的地方断开。 */
function cut(text: string, holes: readonly Span[]): string {
  return without([{ start: 0, end: text.length }], holes)
    .map(({ start, end }) => text.slice(start, end).trim())
    .filter(hasWord)
    .join('\n');
}
/** 台词外面的引号一起去掉。 */
function withQuotes(text: string, { quotes }: ParagraphShape, span: Span): Span {
  const quote = quotes.find((one) => one.start < span.end && span.end <= one.end);
  if (!quote) return span;
  return {
    start: span.start === quote.start ? quote.start - 1 : span.start,
    end: span.end === quote.end ? Math.min(text.length, quote.end + 1) : span.end,
  };
}
const wordsOf = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '');

const SENTENCE = /[^。！？!?…；;\n]*(?:[。！？!?…；;]+[”」』"＂）)】]*|\n|$)/gu;
const sentencesOf = (text: string) =>
  (text.match(SENTENCE) ?? []).map((one) => one.trim()).filter(hasWord);
/** 句子最后的句号写不写都一样，问号和感叹号要留着。不用正则，免得很长一串逗号时算很久。 */
function bare(sentence: string): string {
  let end = sentence.length;
  while (end > 0 && /[。；;，,\s]/.test(sentence[end - 1] ?? '')) end -= 1;
  return sentence.slice(0, end);
}

/** 哪几句换成了哪几句。只加了新的句子时，带上前面或后面的一句，才知道加在哪里。 */
function changedSentences(before: string, after: string): { old: string; next: string }[] {
  const [a, b] = [sentencesOf(before), sentencesOf(after)];
  if (a.length * b.length > 1_000_000) return [{ old: before, next: after }];
  const [x, y] = [a.map(bare), b.map(bare)];
  const matches = align(a.length, b.length, (i, j) => (x[i] === y[j] ? 1 : 0));
  const found: { old: string; next: string }[] = [];
  let [i, j] = [0, 0];
  for (const [toI, toJ] of [...matches, [a.length, b.length] as const]) {
    if (i < toI) found.push({ old: a.slice(i, toI).join(''), next: b.slice(j, toJ).join('') });
    else if (j < toJ) {
      const words = b.slice(j, toJ).join('');
      const [previous, following] = [a[i - 1], a[i]];
      if (previous !== undefined) found.push({ old: previous, next: closed(previous) + words });
      else if (following !== undefined) found.push({ old: following, next: words + following });
      else found.push({ old: '', next: words });
    }
    [i, j] = [toI + 1, toJ + 1];
  }
  return found;
}
/** 后面还要接别的句子。 */
const closed = (sentence: string) =>
  /[。！？!?…；;”」』"＂）)】]$/.test(sentence) ? sentence : `${sentence}。`;

const isEdge = (character: string | undefined) =>
  character === undefined || /[。！？!?…；;\n”」』"＂）)】]/.test(character);

/** 每一句都整句照抄在动作里、只出现一次，才知道要换掉哪几个字。 */
function findEdits(
  action: string,
  sentences: { old: string; next: string }[],
): ActionEdit[] | null {
  const edits: ActionEdit[] = [];
  for (const { old, next } of sentences) {
    const words = bare(old);
    const start = words === '' ? -1 : action.indexOf(words);
    if (start === -1 || action.indexOf(words, start + 1) !== -1) return null;
    let end = start + words.length;
    if (!isEdge(action[start - 1]) || !isEdge(action[end])) return null;
    const text = bare(next);
    if (text === '') while (/[。；;，,\s]/.test(action[end] ?? '')) end += 1;
    if (edits.some((one) => start < one.end && one.start < end)) return null;
    edits.push({ start, end, text });
  }
  return edits;
}
// ---- 新镜头 ----

/** 按原文先摆好，一段一个镜头。冒号前面正好是认识的人时是台词，其余的放进动作。 */
function draftShots(
  source: ScriptSource,
  people: ReadonlyMap<string, string>,
  numbers: readonly number[],
  place: ShotPlace | null,
  /** 最后一场后面还有已有的镜头要挪进来，没有新镜头也留着。 */
  isJoined: boolean,
): OwnShots {
  const mentioned = mentionFinder(people.keys());
  const skipped: number[] = [];
  // 这一集一场都没有时，要新建一场。
  const groups: OwnShots['groups'] = [
    { scene: place ? null : { location: '', time: '' }, shots: [] },
  ];
  for (const number of numbers) {
    const text = source.paragraphs[number - 1] ?? '';
    const shape = source.shapes[number - 1];
    if (!shape || !hasWord(text) || parseEpisodeHeading(text)) {
      skipped.push(number);
    } else if (isHeading(text)) {
      skipped.push(number);
      const heading = readHeadingParts(text);
      groups.push({
        scene: { location: heading.location, time: sceneTimeOf(heading) },
        shots: [],
      });
    } else groups.at(-1)?.shots.push(...draftParagraph(source, number, shape));
  }
  const isKept = (group: OwnShots['groups'][number]) =>
    group.shots.length > 0 || (isJoined && group.scene !== null && group === groups.at(-1));
  return { place, skipped, groups: groups.filter(isKept) };

  function draftParagraph(from: ScriptSource, paragraph: number, shape: ParagraphShape): OwnShot[] {
    const text = from.paragraphs[paragraph - 1] ?? '';
    // 称呼正好是认识的人，或者紧接着他前一句的，才当成台词，其余的留在动作里。
    const speech = possibleSpeech(text, shape);
    const leads = leadsOf({ text, shape, names: [] }, speech);
    const units = speech.flatMap((span, index) => {
      const lead = leads[index];
      const speaker = people.get(lead?.label ?? '');
      const from = speech[index - 1]?.end ?? 0;
      const isJoined = index > 0 && !hasWord(text.slice(from, span.start));
      if (!lead || !speaker || (lead.own === null && !isJoined)) return [];
      return [{ span, lead, speaker }];
    });
    const lines = units.flatMap(({ span, lead, speaker }) =>
      without([span], shape.asides).flatMap((part) => {
        const words = trimSpan(text, part);
        if (!words || !hasWord(text.slice(words.start, words.end))) return [];
        // 括号跟着它后面的那一句。
        const inside = shape.asides.filter(
          (one) => one.start >= span.start && one.end <= words.start,
        );
        const before = [...lead.asides, ...inside].at(-1);
        return splitLongSpan(text, words).map((one, index) => ({
          ...one,
          id: `${one.start}`,
          paragraph,
          characterId: speaker,
          tone:
            before && index === 0
              ? text
                  .slice(before.start + 1, before.end - 1)
                  .trim()
                  .slice(0, LINE_TONE_MAX_LENGTH)
                  .toWellFormed()
              : '',
          offscreen: saysOffscreen(lead.label ?? ''),
        }));
      }),
    );
    const narration =
      lines.length === 0
        ? text.trim()
        : cut(
            text,
            units
              .flatMap(({ span, lead }) => [
                ...lead.asides,
                { start: lead.start ?? span.start, end: span.end },
              ])
              .map((span) => withQuotes(text, shape, span))
              .sort(byStart),
          );
    const action = narration.slice(0, SHOT_ACTION_MAX_LENGTH).toWellFormed();
    const cast = new Set([...mentioned(action)].flatMap((name) => people.get(name) ?? []));
    for (const line of lines) if (!line.offscreen) cast.add(line.characterId);
    return [
      {
        paragraphs: [paragraph],
        durationMs: suggestDurationMs(from, { lines, action }),
        size: null,
        cameraMove: null,
        isRewritten: false,
        action,
        cast: [...cast].slice(0, SHOT_CAST_MAX).map((id) => ({ id })),
        lines: lines
          .slice(0, SHOT_LINES_MAX)
          .map(({ start, end, characterId, tone, offscreen }) => ({
            character: { id: characterId },
            text: text.slice(start, end),
            tone,
            offscreen,
          })),
      },
    ];
  }
}
