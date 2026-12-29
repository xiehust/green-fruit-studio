import { sceneTimeOf, suggestDurationMs } from './breakdown.ts';
import { saysOffscreen, splitLongSpan } from './breakdown-edit.ts';
import type {
  ActionChange,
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
import { readHeadingParts, readStandardHeading } from './scene-heading.ts';
import {
  asidesIn,
  hasWord,
  labelBefore,
  mentionFinder,
  type ParagraphShape,
  parseEpisodeHeading,
  possibleSpeech,
  readSource,
  type ScriptSource,
  type Span,
  type SpokenSpan,
  trimSpan,
  unspokenSpans,
  wholeSpeech,
  without,
} from './script.ts';
import {
  align,
  diffParagraphs,
  diffText,
  mapSpans,
  type ParagraphPair,
  withoutSpaces,
} from './script-diff.ts';
import {
  LINE_TEXT_MAX_LENGTH,
  LINE_TONE_MAX_LENGTH,
  SHOT_ACTION_MAX_LENGTH,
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
/** 动作里要换掉的一处，位置按现在的动作算。 */
export interface ActionEdit extends Span {
  text: string;
}
export interface PlannedAction {
  shotId: string;
  edits: ActionEdit[] | null;
}
export interface Planned extends RescriptPlan {
  parts: Part[];
  actions: Map<string, PlannedAction>;
  /** 每一处新加的台词在新剧本的哪里。 */
  addedLines: Map<string, Span & { paragraph: number }>;
  /** 旧剧本里没有做成镜头的段落。 */
  omitted: number[];
}

const ALL: RescriptChoice[] = ['follow', 'keep', 'own'];
const NOT_FOLLOW: RescriptChoice[] = ['keep', 'own'];
const same = (a: string, b: string) => withoutSpaces(a) === withoutSpaces(b);

/** 比较新旧剧本，列出要决定的每一处。没有动过的镜头不会出现在里面。 */
export function planRescript(input: RescriptInput): RescriptPlan {
  const { rows, changes, unaffected } = compareScripts(input);
  return { rows, changes, unaffected };
}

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
  readonly pairs: ParagraphPair[];
  added: number[];
  readonly deleted: number[];
  readonly parts: Part[] = [];
  readonly changes: RescriptChange[] = [];
  readonly unaffected: Unaffected[] = [];
  readonly actions = new Map<string, PlannedAction>();
  readonly addedLines: Planned['addedLines'] = new Map();
  readonly people: Map<string, string>;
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
    const kept = this.shots.flatMap((shot) => shot.source?.former ?? []);
    const { pairs, added, deleted } = diffParagraphs(this.old, this.next, {
      former: new Map(
        kept.flatMap(({ paragraph, text }) => (paragraph === null ? [] : [[paragraph, text]])),
      ),
      gone: kept.flatMap(({ paragraph, text }) => (paragraph === null ? text : [])),
    });
    this.pairs = pairs;
    this.pairOf = new Map(pairs.map((pair) => [pair.old, pair]));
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
  }

  run(): Planned {
    this.readParts();
    this.compareTitle();
    this.compareEdited();
    this.compareDeleted();
    this.compareUnfilmed();
    this.compareOrder();
    this.readAdded();
    this.changes.sort((a, b) => this.placeOf(a) - this.placeOf(b));
    const { parts, changes, unaffected, actions, addedLines } = this;
    const omitted = this.old.flatMap((_, index) =>
      this.partsOf(index + 1).length === 0 ? index + 1 : [],
    );
    return { rows: this.toRows(), parts, changes, unaffected, actions, addedLines, omitted };
  }

  private isOmitted = (next: number) => this.omitted.has(withoutSpaces(this.textOf(next)));
  private textOf(next: number) {
    return this.next[next - 1] ?? '';
  }
  private shapeOf(next: number): ParagraphShape {
    return this.source.shapes[next - 1] ?? { colons: [], quotes: [], asides: [] };
  }
  private shot(id: string): RescriptShot {
    const shot = this.shots.find((one) => one.id === id);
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
      const pair = this.pairs.find((one) => one.next === index + 1);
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
    if (words !== null) {
      const spans = words === text ? lines : mapSpans(text, words, lines);
      for (const [index, line] of lines.entries()) {
        const span = spans[index];
        if (span) places.set(line.lineId, { start: span.start, end: span.end });
      }
    }
    this.parts.push({ ...part, places, keys: [] });
  }

  private partsOf = (old: number) => this.parts.filter((part) => part.old === old);

  private add<T extends RescriptChange>(change: T, parts: readonly Part[] = []): T {
    this.changes.push(change);
    for (const part of parts) part.keys.push(change.key);
    return change;
  }

  // ---- 集名 ----

  private compareTitle() {
    const { old, next, episode } = this.input;
    if (old.title === next.title || next.title === '') return;
    if (episode.title === next.title) return;
    this.add({
      kind: 'title',
      key: 'title',
      old: [],
      next: [],
      choices: ALL,
      preset: null,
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
      const isMarks = wordsOf(this.old[old - 1] ?? '') === wordsOf(this.textOf(next));
      this.unaffected.push({
        old,
        next,
        reason: isMarks ? 'marks' : isDone ? 'already' : 'unspoken',
      });
    }
  }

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
    const oldShape = readSource([before]).shapes[0] ?? this.shapeOf(0);
    const newShape = this.shapeOf(next);
    const owned = parts
      .flatMap((part) => part.lines.map((line) => ({ part, line })))
      .sort((a, b) => a.line.start - b.line.start);
    const spans = mapSpans(
      before,
      after,
      owned.map(({ line }) => line),
    );
    const places = spans.map((span, index) => {
      const line = owned[index]?.line;
      return span && line ? refine(before, line, oldShape, after, span, newShape) : null;
    });

    const oldLeads = leadsOf(
      before,
      oldShape,
      owned.map(({ line }) => line),
    );
    const newLeads = leadsOf(
      after,
      newShape,
      places.map((place) => place?.span ?? null),
    );
    const isExact = (label: string | null) => label !== null && this.people.has(label);
    /** 不认识的人，已经问过是谁，不再当作动作问一遍。 */
    const asLabel = new Set<string | null>();
    for (const [index, { part, line }] of owned.entries()) {
      const place = places[index];
      if (place) part.places.set(line.lineId, place.span);
      else part.places.delete(line.lineId);
      const lead = { old: oldLeads[index], new: newLeads[index] };
      const asks = this.compareLine({
        old,
        next,
        part,
        line,
        before,
        after,
        place: place ?? null,
        lead,
      });
      if (asks) asLabel.add(lead.new?.own ?? null);
    }

    const spoken = places.flatMap((place): SpokenSpan[] =>
      place ? [{ ...place.span, isNamed: isExact }] : [],
    );
    const asked = this.compareUnclaimed({ old, next, parts, before, oldShape, spoken });

    // 台词之外的字。正好是称呼的不算，它们已经在台词里比过。
    const holes = (
      text: string,
      shape: ParagraphShape,
      lines: readonly (Span | null)[],
      leads: readonly Lead[],
      more: readonly Span[],
    ) =>
      [
        ...lines.flatMap((span, index) => {
          if (!span) return [];
          const lead = leads[index];
          const isLabel = isExact(lead?.own ?? null) || asLabel.has(lead?.own ?? null);
          const from = lead?.start !== undefined && isLabel ? lead.start : span.start;
          const asides = (lead?.asides ?? []).filter((one) => one.end <= span.start);
          return [...asides, { start: from, end: span.end }];
        }),
        ...more,
      ]
        .map((span) => withQuotes(text, shape, span))
        .sort((a, b) => a.start - b.start);
    const oldNarration = cut(
      before,
      holes(
        before,
        oldShape,
        owned.map(({ line }) => line),
        oldLeads,
        asked.old,
      ),
    );
    const newNarration = cut(
      after,
      holes(
        after,
        newShape,
        places.map((place) => place?.span ?? null),
        newLeads,
        asked.new,
      ),
    );
    this.compareNarration({
      old: [old],
      next: [next],
      parts,
      before: oldNarration,
      after: newNarration,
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
  }: {
    old: number;
    next: number;
    part: Part;
    line: Span & { lineId: string };
    before: string;
    after: string;
    place: { span: Span; problem: RescriptProblem | null } | null;
    lead: { old: Lead | undefined; new: Lead | undefined };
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
    const { id: lineId, ...before } = current;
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

    const [oldLabel, newLabel] = [lead.old?.label ?? null, lead.new?.label ?? null];
    if (oldLabel !== newLabel) {
      const speaker = newLabel === null ? undefined : this.people.get(newLabel);
      if (speaker) after.characterId = speaker;
      else if (!this.isStill(before.characterId, oldLabel, newLabel)) problems.push('speaker');
      if (newLabel !== null && saysOffscreen(newLabel) !== saysOffscreen(oldLabel ?? '')) {
        after.offscreen = saysOffscreen(newLabel);
      }
    }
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

  /** 新的一段里可能在说话、还没有人念的字，原来没有的才问。返回新旧两边这样的字，它们不算叙述。 */
  private compareUnclaimed({
    old,
    next,
    parts,
    before,
    oldShape,
    spoken,
  }: {
    old: number;
    next: number;
    parts: Part[];
    before: string;
    oldShape: ParagraphShape;
    spoken: SpokenSpan[];
  }): { old: Span[]; new: Span[] } {
    const after = this.textOf(next);
    const shape = this.shapeOf(next);
    const isNamed = (label: string) => this.people.has(label);
    const owned = parts
      .flatMap((part) => part.lines)
      .sort((a, b) => a.start - b.start)
      .map(({ start, end }): SpokenSpan => ({ start, end, isNamed }));
    const find = (text: string, one: ParagraphShape, lines: SpokenSpan[]) =>
      lines.length > 0 ? unspokenSpans(text, one, lines) : possibleSpeech(text, one);
    const asked = find(before, oldShape, owned);
    // 原来就写着冒号或引号、但没有人说的（“特写：……”），整段都算叙述。
    if (owned.length === 0 && asked.length > 0) return { old: [], new: [] };
    const known = new Set(asked.map((span) => withoutSpaces(before.slice(span.start, span.end))));
    const fresh = find(after, shape, spoken).flatMap((span) => {
      const words = trimSpan(after, span);
      if (!words || known.has(withoutSpaces(after.slice(words.start, words.end)))) return [];
      return words;
    });
    for (const span of fresh) {
      const previous = spoken.filter((line) => line.end <= span.start).at(-1);
      const lead = labelBefore(after, previous?.end ?? 0, span.start);
      const owner = parts.find((part) =>
        [...part.places.values()].some((place) => place.end === previous?.end),
      );
      const part = owner ?? parts[0];
      if (!part) continue;
      const shot = this.shot(part.shotId);
      const lineId = [...part.places].find(([, place]) => place.end === previous?.end)?.[0];
      const like = shot.lines.find((line) => line.id === lineId);
      const characterId = lead
        ? (this.people.get(lead.label) ?? '')
        : previous
          ? (like?.characterId ?? '')
          : '';
      const text = after.slice(span.start, span.end);
      const inner = asidesIn(after, shape, span);
      const problems: RescriptProblem[] = [
        ...(characterId === '' ? (['speaker'] as const) : []),
        ...(inner ? (['aside'] as const) : []),
        ...(text.length > LINE_TEXT_MAX_LENGTH ? (['long'] as const) : []),
      ];
      const key = `words:${shot.id}:${old}:${span.start}`;
      this.addedLines.set(key, { ...span, paragraph: next });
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
            characterId,
            text,
            tone: '',
            offscreen: saysOffscreen(lead?.label ?? '') || (!lead && (like?.offscreen ?? false)),
          },
        },
        [part],
      );
    }
    return { old: asked, new: find(after, shape, spoken) };
  }

  // ---- 叙述 ----

  private compareNarration({
    old,
    next,
    parts,
    before,
    after,
    preset = null,
  }: {
    old: number[];
    next: number[];
    parts: readonly Part[];
    before: string;
    after: string;
    preset?: RescriptChoice | null;
  }) {
    if (wordsOf(before) === wordsOf(after)) return;
    const sentences = changedSentences(before, after);
    const planned = parts.map((part) => {
      const shot = this.shot(part.shotId);
      const own = shot.source?.action;
      const isOurs = typeof own === 'string' && own === shot.action;
      const edits = isOurs ? findEdits(shot.action, sentences) : null;
      return { part, shot, isOurs, edits: edits && this.withoutOverlap(shot.id, edits) };
    });
    // 一段拆给了几个镜头时，照抄了这几个字的那个镜头要改，别的不用。
    const found = planned.filter(({ edits }) => edits !== null);
    for (const { part, shot, isOurs, edits } of found.length > 0 ? found : planned) {
      const key = `action:${shot.id}:${old.join('-')}`;
      this.actions.set(key, { shotId: shot.id, edits });
      const change: ActionChange = {
        kind: 'action',
        key,
        old,
        next,
        choices: edits ? ALL : NOT_FOLLOW,
        preset,
        problems: edits ? [] : [isOurs ? 'paraphrased' : 'rewritten'],
        shotId: shot.id,
        before: shot.action,
        after: edits && editAction(shot.action, edits),
      };
      this.add(change, [part]);
    }
  }

  /** 和这个镜头别处要换的字重叠时，不能都照着改。 */
  private withoutOverlap(shotId: string, edits: ActionEdit[]): ActionEdit[] | null {
    const others = [...this.actions.values()].flatMap((one) =>
      one.shotId === shotId ? (one.edits ?? []) : [],
    );
    const overlaps = edits.some((a) => others.some((b) => a.start < b.end && b.start < a.end));
    return overlaps ? null : edits;
  }

  // ---- 删掉的 ----

  private compareDeleted() {
    for (const shot of this.shots) {
      const parts = this.parts.filter((part) => part.shotId === shot.id && part.old !== null);
      const gone = parts.filter((part) => part.next === null);
      if (gone.length === 0) continue;
      const old = gone.flatMap((part) => part.old ?? []);
      if (gone.length === parts.length) {
        const restored = this.parts.some((part) => part.shotId === shot.id && part.isRestored);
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
    for (const old of this.deleted) {
      const isListed =
        this.changes.some((change) => change.old.includes(old)) ||
        this.unaffected.some((one) => one.old === old);
      if (!isListed) this.unaffected.push({ old, next: null, reason: 'no_shot' });
    }
  }

  private compareDeletedPart(shot: RescriptShot, part: Part) {
    const old = part.old ?? 0;
    const shape = readSource([part.text]).shapes[0] ?? this.shapeOf(0);
    const leads = leadsOf(part.text, shape, part.lines);
    for (const { lineId } of part.lines) {
      const current = shot.lines.find(({ id }) => id === lineId);
      if (!current) continue;
      const { id, ...before } = current;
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
    for (const { old, next, same: isSame } of this.pairs) {
      if (isSame || this.partsOf(old).length > 0) continue;
      const [before, after] = [this.old[old - 1] ?? '', this.textOf(next)];
      if (this.isOmitted(next)) {
        this.unaffected.push({ old, next, reason: 'no_shot' });
      } else if (parseEpisodeHeading(before) && parseEpisodeHeading(after)) {
        this.unaffected.push({ old, next, reason: 'title' });
      } else if (isHeading(before) || isHeading(after)) {
        this.compareHeading(old, next);
      } else if (wordsOf(before) === wordsOf(after)) {
        this.unaffected.push({ old, next, reason: 'marks' });
      } else {
        this.addUnfilmed([old], [next], 'keep');
      }
    }
  }

  private compareHeading(old: number, next: number) {
    const scene = this.sceneAfter(old);
    // 紧接着又是下一场的标题，说明这一场是空的。
    const following = this.old.findIndex(
      (text, index) => index >= old && isHeading(text) && readHeadingParts(text).numbered,
    );
    const isEmpty =
      following !== -1 &&
      !this.parts.some((part) => (part.old ?? 0) > old && (part.old ?? 0) <= following);
    if (!scene || isEmpty) {
      this.unaffected.push({ old, next, reason: 'no_shot' });
      return;
    }
    const [from, to] = [this.old[old - 1] ?? '', this.textOf(next)];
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
      key: `scene:${scene.id}:${old}`,
      old: [old],
      next: [next],
      choices: isCertain ? ALL : NOT_FOLLOW,
      preset: null,
      problems: isCertain ? [] : ['heading'],
      sceneId: scene.id,
      before: { location: scene.location, time: scene.time },
      after: suggested,
    });
  }

  /** 旧的这一段后面，第一个有镜头的段落在哪一场。 */
  private sceneAfter(old: number): RescriptScene | null {
    for (let at = old; at <= this.old.length; at += 1) {
      const [part] = this.partsOf(at);
      if (part) return this.sceneOf.get(part.shotId) ?? null;
    }
    return null;
  }

  // ---- 换了先后 ----

  private compareOrder() {
    for (const block of this.movedBlocks()) {
      const ids = new Set(block.map((pair) => pair.old));
      const inside = (shot: RescriptShot) => {
        const own = this.parts.filter((part) => part.shotId === shot.id && part.next !== null);
        const moved = own.filter((part) => ids.has(part.old ?? 0));
        return { some: moved.length > 0, all: moved.length > 0 && moved.length === own.length };
      };
      const touched = this.shots.filter((shot) => inside(shot).some);
      const whole = touched.filter((shot) => inside(shot).all);
      const [changes, others] = [this.changes.length, this.unaffected.length];
      for (const shot of touched.filter((one) => !whole.includes(one))) {
        this.compareInside(shot, block);
      }
      const scenes = this.input.episode.scenes.filter((scene) => {
        const sourced = scene.shots.filter((shot) => shot.source?.paragraphs.length);
        const heading = block.some(
          (pair) => this.partsOf(pair.old).length === 0 && this.sceneAfter(pair.old) === scene,
        );
        return heading && sourced.length > 0 && sourced.every((shot) => whole.includes(shot));
      });
      for (const scene of scenes) this.moveScene(scene, block);
      const rest = whole.filter((shot) => !scenes.includes(this.sceneOf.get(shot.id) as never));
      if (rest.length > 0) this.moveShots(rest, block);
      const listed = new Set([
        ...this.changes.slice(changes).flatMap((change) => change.old),
        ...this.unaffected.slice(others).map((one) => one.old),
      ]);
      for (const { old, next } of block) {
        if (!listed.has(old)) this.unaffected.push({ old, next, reason: 'no_shot' });
      }
    }
  }

  /** 一起挪动的几段：在新旧两边都连着，中间没有别的对得上的段落。 */
  private movedBlocks(): ParagraphPair[][] {
    const blocks: ParagraphPair[][] = [];
    const byNext = this.pairs;
    const byOld = [...this.pairs].sort((a, b) => a.old - b.old);
    for (const [index, pair] of byNext.entries()) {
      if (!pair.moved) continue;
      const previous = byNext[index - 1];
      const isJoined =
        previous?.moved &&
        byOld[byOld.indexOf(pair) - 1] === previous &&
        !this.parts.some(
          ({ old, next }) =>
            old === null && next !== null && next > previous.next && next < pair.next,
        );
      const last = blocks.at(-1);
      if (isJoined && last) last.push(pair);
      else blocks.push([pair]);
    }
    return blocks;
  }

  /** 挪到了同一个镜头的别的段落旁边时，只是台词的先后变了。 */
  private compareInside(shot: RescriptShot, block: readonly ParagraphPair[]) {
    const old = block.map((pair) => pair.old);
    const next = block.map((pair) => pair.next);
    const own = this.parts.filter((part) => part.shotId === shot.id && part.next !== null);
    const numbers = own.map((part) => part.next ?? 0).sort((a, b) => a - b);
    const isTogether = this.pairs
      .filter((pair) => pair.next > (numbers[0] ?? 0) && pair.next < (numbers.at(-1) ?? 0))
      .every((pair) => numbers.includes(pair.next) || this.partsOf(pair.old).length === 0);
    if (!isTogether) {
      this.add({
        kind: 'moved',
        key: `moved:${shot.id}:${old[0]}`,
        old,
        next,
        choices: ['keep'],
        preset: null,
        problems: ['partial'],
        shotIds: [shot.id],
        sceneId: null,
        to: this.placeAt(next[0] ?? 1, new Set([shot.id])),
        splits: [],
      });
      return;
    }
    const lineIds = sortLines(shot, own);
    if (lineIds.join() === shot.lines.map((line) => line.id).join()) {
      this.unaffected.push({ old: old[0] ?? null, next: next[0] ?? null, reason: 'inside_shot' });
      return;
    }
    if (this.changes.some((change) => change.key === `order:${shot.id}`)) return;
    this.add({
      kind: 'line_order',
      key: `order:${shot.id}`,
      old,
      next,
      choices: ['follow', 'keep'],
      preset: null,
      problems: [],
      shotId: shot.id,
      lineIds,
    });
  }

  private moveScene(scene: RescriptScene, block: readonly ParagraphPair[]) {
    const own = block.filter(
      (pair) =>
        this.partsOf(pair.old).some((part) => this.sceneOf.get(part.shotId) === scene) ||
        this.sceneAfter(pair.old) === scene,
    );
    const { scenes } = this.input.episode;
    const others = scenes.filter((one) => one !== scene);
    let after: string | null = null;
    for (let next = (own[0]?.next ?? 1) - 1; next > 0 && after === null; next -= 1) {
      const found = this.shotAt(next, new Set(scene.shots.map((shot) => shot.id)));
      if (found) after = this.sceneOf.get(found)?.id ?? null;
    }
    const order = others.flatMap((one) => (one.id === after ? [one, scene] : [one]));
    if (after === null) order.unshift(scene);
    this.addMove(own, {
      isSame: order.every((one, index) => one === scenes[index]) || this.isInOrder(scene.shots),
      key: `moved:${scene.id}`,
      shotIds: scene.shots.map((shot) => shot.id),
      sceneId: scene.id,
      to: { afterSceneId: after },
      splits: [],
    });
  }

  private moveShots(shots: RescriptShot[], block: readonly ParagraphPair[]) {
    const ids = new Set(shots.map((shot) => shot.id));
    const own = block.filter((pair) => this.partsOf(pair.old).some((part) => ids.has(part.shotId)));
    const next = own[0]?.next ?? 1;
    const to = this.placeAt(next, ids);
    const target = this.input.episode.scenes.find((scene) => scene.id === to?.sceneId);
    const order = moveShots(target?.shots ?? [], shots, to?.after ?? null);
    const splits = shots.filter((shot) => {
      const mates = this.shots.filter((one) => one.segmentId === shot.segmentId);
      return mates.some((mate) => !ids.has(mate.id));
    });
    this.addMove(own, {
      isSame:
        // 中间隔着一个标题，又不知道它是哪一场的，就说不准换了场，只看先后。
        (shots.every((shot) => this.sceneOf.get(shot.id) === target) ||
          this.isUnderUnknown(next, ids)) &&
        (order.every((shot, index) => shot === target?.shots[index]) || this.isInOrder(shots)),
      key: `moved:${shots[0]?.id}`,
      shotIds: shots.map((shot) => shot.id),
      sceneId: null,
      to,
      splits: splits.map((shot) => shot.id),
    });
  }

  /** 这几个镜头和别的有出处的镜头，现在的先后已经和新剧本一样。 */
  private isInOrder(shots: readonly RescriptShot[]): boolean {
    const places = this.shots.flatMap((shot) => {
      const next = this.parts.flatMap((part) => (part.shotId === shot.id ? (part.next ?? []) : []));
      return next.length > 0 ? [{ isMoving: shots.includes(shot), next: Math.min(...next) }] : [];
    });
    return places.every((one, index) =>
      places
        .slice(index + 1)
        .every((later) => one.isMoving === later.isMoving || one.next <= later.next),
    );
  }

  private addMove(
    pairs: readonly ParagraphPair[],
    {
      isSame,
      ...change
    }: Pick<MovedChange, 'key' | 'shotIds' | 'sceneId' | 'to' | 'splits'> & { isSame: boolean },
  ) {
    if (isSame) {
      for (const { old, next } of pairs) this.unaffected.push({ old, next, reason: 'already' });
      return;
    }
    this.add({
      kind: 'moved',
      old: pairs.map((pair) => pair.old),
      next: pairs.map((pair) => pair.next),
      choices: ['follow', 'keep'],
      preset: null,
      problems: [],
      ...change,
    });
  }

  /** 新的这一段对应的最后一个镜头，except 里的不算。 */
  private shotAt(next: number, except: ReadonlySet<string>): string | null {
    const ids = new Set(this.parts.flatMap((part) => (part.next === next ? part.shotId : [])));
    return this.shots.findLast((shot) => ids.has(shot.id) && !except.has(shot.id))?.id ?? null;
  }

  /** 新的这一段该放在哪个镜头后面：看它前面的段落。前面是场次标题时，放在那一场的最前。 */
  private placeAt(next: number, except: ReadonlySet<string>): ShotPlace | null {
    for (let at = next - 1; at > 0; at -= 1) {
      const after = this.shotAt(at, except);
      const scene = after && this.sceneOf.get(after);
      if (after && scene) return { sceneId: scene.id, after };
      const pair = this.pairs.find((one) => one.next === at);
      const under = pair && isHeading(this.textOf(at)) ? this.sceneAfter(pair.old) : null;
      if (under) return { sceneId: under.id, after: null };
    }
    const [first] = this.input.episode.scenes;
    return first ? { sceneId: first.id, after: null } : null;
  }

  /** 新的这一段前面最近的标题，不知道是哪一场的，例如那一场还没有镜头。 */
  private isUnderUnknown(next: number, except: ReadonlySet<string>): boolean {
    for (let at = next - 1; at > 0; at -= 1) {
      if (this.shotAt(at, except)) return false;
      if (!isHeading(this.textOf(at))) continue;
      const pair = this.pairs.find((one) => one.next === at);
      if (!pair || !this.sceneAfter(pair.old)) return true;
    }
    return false;
  }

  // ---- 新加的 ----

  private readAdded() {
    const isKnown = (next: number) => this.isOmitted(next) || !hasWord(this.textOf(next));
    for (const next of this.added.filter(isKnown)) {
      this.unaffected.push({ old: null, next, reason: 'no_shot' });
    }
    this.added = this.added.filter((next) => !isKnown(next));
    let block: number[] = [];
    const flush = () => {
      if (block.length === 0) return;
      if (block.every((next) => parseEpisodeHeading(this.textOf(next)))) {
        for (const next of block) this.unaffected.push({ old: null, next, reason: 'title' });
      } else this.addUnfilmed([], block, null);
      block = [];
    };
    for (const next of this.added) {
      if (block.length > 0 && next !== (block.at(-1) ?? 0) + 1) flush();
      block.push(next);
    }
    flush();
  }

  private addUnfilmed(old: number[], next: number[], preset: RescriptChoice | null) {
    const place = this.placeAt(next[0] ?? 1, new Set());
    const change: AddedChange = {
      kind: 'added',
      key: old.length > 0 ? `unfilmed:${old[0]}` : `added:${next[0]}-${next.at(-1)}`,
      old,
      next,
      choices: NOT_FOLLOW,
      preset,
      problems: [],
      place,
      draft: draftShots(this.source, this.people, next, place),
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
}

function leadsOf(text: string, shape: ParagraphShape, lines: readonly (Span | null)[]): Lead[] {
  let label: string | null = null;
  let from = 0;
  return lines.map((line) => {
    if (!line) return { label, own: null, start: undefined, tone: '', asides: [] };
    const own = labelBefore(text, from, line.start);
    label = own?.label ?? label;
    const asides = shape.asides.filter((one) => one.start >= from && one.end <= line.start);
    const tone = asides.map((one) => text.slice(one.start + 1, one.end - 1).trim()).join('，');
    from = line.end;
    return { label, own: own?.label ?? null, start: own?.start, tone, asides };
  });
}

/** 新的位置里多带进来的引号、括号和引号外面的字，去掉；分不清的写明。 */
function refine(
  oldText: string,
  oldLine: Span,
  oldShape: ParagraphShape,
  newText: string,
  mapped: Span,
  newShape: ParagraphShape,
): { span: Span; problem: RescriptProblem | null } | null {
  const isWhole = wholeSpeech(newText, newShape);
  const trimmed = trimSpan(newText, mapped);
  if (!trimmed) return null;
  let span =
    isWhole && trimmed.start === isWhole.start - 1 && trimmed.end === isWhole.end + 1
      ? isWhole
      : trimmed;
  let problem: RescriptProblem | null = null;
  const hadAside = asidesIn(oldText, oldShape, oldLine) !== null;
  const inner = hadAside ? null : asidesIn(newText, newShape, span);
  if (inner) {
    const [only, ...others] = inner.spoken;
    if (only && others.length === 0) span = only;
    else problem = 'aside';
  }
  if (
    !hasWord(newText.slice(span.start, span.end)) &&
    hasWord(oldText.slice(oldLine.start, oldLine.end))
  ) {
    return null;
  }
  const colonsIn = (shape: ParagraphShape, one: Span) =>
    shape.colons.filter((at) => at > one.start && at <= one.end).length;
  if (colonsIn(newShape, span) > colonsIn(oldShape, oldLine)) problem ??= 'colon';
  return { span, problem };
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
/** 句子最后的句号写不写都一样，问号和感叹号要留着。 */
const bare = (sentence: string) => sentence.replace(/[。；;，,\s]+$/, '');

/** 哪几句换成了哪几句。只加了新的句子时，带上前面或后面的一句，才知道加在哪里。 */
function changedSentences(before: string, after: string): { old: string; next: string }[] {
  const [a, b] = [sentencesOf(before), sentencesOf(after)];
  if (a.length * b.length > 1_000_000) return [{ old: before, next: after }];
  const matches = align(a.length, b.length, (i, j) =>
    bare(a[i] ?? '') === bare(b[j] ?? '') ? 1 : 0,
  );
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
export const editAction = (action: string, edits: readonly ActionEdit[]) =>
  [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce(
      (text, { start, end, text: words }) => text.slice(0, start) + words + text.slice(end),
      action,
    )
    .trim();

// ---- 新镜头 ----

/** 像场次标题：有编号，或者写着时间和内外景。只用来提醒和先摆好，都要主人看过。 */
export function isHeading(text: string): boolean {
  if (text.trim().length > 60 || /[。！？!?；;“”"「」…]/.test(text)) return false;
  const { numbered, location, time, setting } = readHeadingParts(text);
  return (
    (numbered && location.length <= 20) || (location !== '' && time !== '' && setting !== null)
  );
}

/** 按原文先摆好，一段一个镜头。冒号前面正好是认识的人时是台词，其余的放进动作。 */
function draftShots(
  source: ScriptSource,
  people: ReadonlyMap<string, string>,
  numbers: readonly number[],
  place: ShotPlace | null,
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
  return { place, skipped, groups: groups.filter(({ shots }) => shots.length > 0) };

  function draftParagraph(from: ScriptSource, paragraph: number, shape: ParagraphShape): OwnShot[] {
    const text = from.paragraphs[paragraph - 1] ?? '';
    const lead = labelBefore(text, 0, shape.colons[0] ?? 0);
    const speaker = lead && people.get(lead.label);
    const spans = speaker
      ? without(possibleSpeech(text, shape), shape.asides).flatMap((span) => {
          const words = trimSpan(text, span);
          return words && hasWord(text.slice(words.start, words.end))
            ? splitLongSpan(text, words)
            : [];
        })
      : [];
    const lines = spans.map((span, index) => ({
      id: String(index),
      paragraph,
      ...span,
      characterId: null,
      tone: shape.asides
        .filter((one) => one.end <= span.start && one.start >= (spans[index - 1]?.end ?? 0))
        .map((one) => text.slice(one.start + 1, one.end - 1).trim())
        .join('，')
        .slice(0, LINE_TONE_MAX_LENGTH),
      offscreen: saysOffscreen(lead?.label ?? ''),
    }));
    const action =
      lines.length > 0 ? '' : text.trim().slice(0, SHOT_ACTION_MAX_LENGTH).toWellFormed();
    const cast = new Set([...mentioned(action)].flatMap((name) => people.get(name) ?? []));
    if (speaker && lines.some((line) => !line.offscreen)) cast.add(speaker);
    return [
      {
        paragraphs: [paragraph],
        durationMs: suggestDurationMs(from, { lines, action }),
        size: null,
        cameraMove: null,
        isRewritten: false,
        action,
        cast: [...cast].slice(0, SHOT_CAST_MAX).map((id) => ({ id })),
        lines: lines.slice(0, SHOT_LINES_MAX).map(({ start, end, tone, offscreen }) => ({
          character: { id: speaker ?? '' },
          text: text.slice(start, end),
          tone,
          offscreen,
        })),
      },
    ];
  }
}
