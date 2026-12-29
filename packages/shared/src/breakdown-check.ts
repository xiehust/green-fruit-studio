import {
  type BreakdownContent,
  type BreakdownOperation,
  comparePlaces,
  DRAFT_SHOT_MAX_MS,
  DRAFT_SHOT_MIN_MS,
  type DraftCharacter,
  type DraftLine,
  type DraftScene,
  type DraftShot,
  findWritten,
  groupSegments,
  linesOf,
  lineText,
  locationsOf,
  namesOf,
  neededMs,
  OPERATION_PARAGRAPHS_MAX,
  OPERATIONS_MAX,
  type SegmentLimits,
  shotsOf,
  writtenNamesOf,
} from './breakdown.ts';
import {
  differentKey,
  findByLabel,
  findOverlap,
  findSplit,
  nameKey,
  splitLongSpan,
  spokenAt,
  unplacedSpeech,
} from './breakdown-edit.ts';
import {
  mentionedNames,
  mentionFinder,
  narrationOf,
  needsShot,
  type SceneHeading,
  type ScriptSource,
  type SpeechSpan,
  speaksAs,
} from './script.ts';
import { ALIASES_MAX, isSingleCharacter } from './settings.ts';
import { SHOT_LINES_MAX, seconds } from './shots.ts';

/** 作品里已经有的角色和地点，用来和拆分稿对上。 */
export interface KnownSettings {
  characters: {
    id: string;
    name: string;
    aliases: string[];
    disabled: boolean;
    looks: { id: string; name: string; disabled: boolean }[];
  }[];
  locations: { id: string; name: string; disabled: boolean }[];
}

export type IssueCode =
  | 'uncovered'
  | 'missing_line'
  | 'possible_line'
  | 'line_order'
  | 'shot_order'
  | 'mixed_speakers'
  | 'format_in_shot'
  | 'scene_spans_headings'
  | 'location_differs'
  | 'absent_in_action'
  | 'uneven_duration'
  | 'too_short'
  | 'no_speaker'
  | 'speaker_differs'
  | 'speaker_not_visible'
  | 'speech_too_long'
  | 'unusual_duration'
  | 'over_limit'
  | 'empty_shot'
  | 'empty_scene'
  | 'no_shots'
  | 'no_location'
  | 'location_not_in_script'
  | 'location_disabled'
  | 'alias_unconfirmed'
  | 'maybe_same_person'
  | 'maybe_alias'
  | 'name_not_in_script'
  | 'known_character'
  | 'known_conflict'
  | 'character_disabled'
  | 'too_many_aliases';

/**
 * 一种处理办法，界面照着显示成按钮。有 operations 的点了就执行；有 edit 的要主人自己填，
 * 打开对应的编辑框。
 */
export type IssueOption =
  | { label: string; operations: BreakdownOperation[] }
  | { label: string; edit: { kind: 'scene' | 'shot' | 'line' | 'character'; id: string } };

export interface BreakdownIssue {
  /** 同一个问题的 key 不变，标成“不用处理”时用它。 */
  key: string;
  code: IssueCode;
  title: string;
  detail: string;
  /** 在哪里。 */
  paragraphs: number[];
  shotIds: string[];
  /** 问的是哪些叫法，在原文里标出来。 */
  names: string[];
  /** true：不解决就不能确认。其余的不处理也能继续。 */
  blocking: boolean;
  options: IssueOption[];
}

export interface CheckInput {
  source: ScriptSource;
  content: BreakdownContent;
  known: KnownSettings;
  limits: SegmentLimits;
}

/** 列出全部要主人看一眼的地方。按先后排列，必须处理的在前。已经标成“不用处理”的不列。 */
export function checkBreakdown(input: CheckInput): BreakdownIssue[] {
  const issues = [
    ...checkShape(input),
    ...checkCoverage(input),
    ...checkLines(input),
    ...checkOrder(input),
    ...checkHeadings(input),
    ...checkActions(input),
    ...checkDurations(input),
    ...checkSegments(input),
    ...checkCharacters(input),
    ...checkLocations(input),
  ].filter((issue) => issue.blocking || !input.content.dismissed.includes(issue.key));
  return [...issues.filter((issue) => issue.blocking), ...issues.filter((one) => !one.blocking)];
}

const issue = (
  key: string,
  code: IssueCode,
  title: string,
  detail: string,
  rest: Partial<BreakdownIssue> = {},
): BreakdownIssue => ({
  key,
  code,
  title,
  detail,
  paragraphs: [],
  shotIds: [],
  names: [],
  blocking: false,
  options: [],
  ...rest,
});

const dismiss = (label: string, key: string): IssueOption => ({
  label,
  operations: [{ type: 'dismiss', key }],
});

/** 编号有长度上限，所以把很多个部分压成一个短的数。万一重复，只会少提醒一次。 */
function digest(parts: readonly string[]): string {
  let hash = 0xcbf29ce484222325n;
  for (const character of parts.join('\n')) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(character.codePointAt(0) ?? 0)) * 0x100000001b3n);
  }
  return hash.toString(36);
}

/** 一集里第几个镜头，从 1 开始。 */
const numberOf = (content: BreakdownContent, shot: DraftShot) => shotsOf(content).indexOf(shot) + 1;

/** 在界面上显示一小段原文。 */
function excerpt(text: string): string {
  const characters = [...text.trim()];
  return characters.length > 24 ? `${characters.slice(0, 22).join('')}……` : characters.join('');
}

// ---- 场和镜头 ----

function checkShape({ content }: CheckInput): BreakdownIssue[] {
  if (shotsOf(content).length === 0) {
    return [
      issue('no_shots', 'no_shots', '还没有镜头', '至少要有一个镜头才能确认', { blocking: true }),
    ];
  }
  const scenes = content.scenes.flatMap((scene, index) =>
    scene.shots.length > 0
      ? []
      : issue(
          `empty_scene:${scene.id}`,
          'empty_scene',
          `第 ${index + 1} 场没有镜头`,
          '确认之后会是空的一场',
          {
            options: [
              { label: '删除这一场', operations: [{ type: 'remove_scene', sceneId: scene.id }] },
              dismiss('留着', `empty_scene:${scene.id}`),
            ],
          },
        ),
  );
  const shots = shotsOf(content).flatMap((shot) => {
    if (shot.action !== '' || shot.lines.length > 0) return [];
    return issue(
      `empty_shot:${shot.id}`,
      'empty_shot',
      `镜头 ${numberOf(content, shot)} 是空的`,
      '没有动作，也没有台词，之后不能生成视频',
      {
        shotIds: [shot.id],
        paragraphs: shot.paragraphs,
        options: [
          { label: '写动作', edit: { kind: 'shot', id: shot.id } },
          { label: '删除这个镜头', operations: [{ type: 'remove_shot', shotId: shot.id }] },
        ],
      },
    );
  });
  return [...scenes, ...shots];
}

// ---- 原文的去处 ----

/** 需要镜头、但没有放进任何镜头、也没有标成“不要”的段落。 */
export function uncoveredParagraphs({ infos }: ScriptSource, content: BreakdownContent): number[] {
  const placed = new Set([
    ...content.skipped,
    ...shotsOf(content).flatMap((shot) => shot.paragraphs),
  ]);
  return infos.flatMap((info, index) =>
    needsShot(info) && !placed.has(index + 1) ? [index + 1] : [],
  );
}

/** 离这一段最近的镜头：前面的优先，没有就用后面的。 */
function nearestShot(content: BreakdownContent, paragraph: number): DraftShot | undefined {
  const shots = shotsOf(content).filter((shot) => shot.paragraphs.length > 0);
  const before = shots.filter((shot) => (shot.paragraphs[0] ?? 0) <= paragraph);
  const lastOf = (shot: DraftShot) =>
    Math.max(...shot.paragraphs.filter((number) => number <= paragraph));
  return before.length > 0
    ? before.reduce((best, shot) => (lastOf(shot) >= lastOf(best) ? shot : best))
    : (shots[0] ?? shotsOf(content)[0]);
}

function checkCoverage({ source, content }: CheckInput): BreakdownIssue[] {
  // 连在一起的几段一起问，不用一段一段点。
  const groups: number[][] = [];
  const isBetween = (from: number, to: number) =>
    source.infos.slice(from, to - 1).every((info) => !needsShot(info));
  const isOmitted = (number: number) => content.withoutShot.includes(number);
  for (const number of uncoveredParagraphs(source, content)) {
    const last = groups.at(-1);
    const previous = last?.at(-1);
    if (
      last &&
      last.length < OPERATION_PARAGRAPHS_MAX &&
      previous !== undefined &&
      isBetween(previous, number) &&
      isOmitted(previous) === isOmitted(number)
    )
      last.push(number);
    else groups.push([number]);
  }
  return groups.map((paragraphs) => {
    const [first = 1] = paragraphs;
    const words = paragraphs.map((number) => source.paragraphs[number - 1] ?? '');
    const shot = nearestShot(content, first);
    const scene = content.scenes.find((one) => shot && one.shots.includes(shot));
    const hasSpeech = paragraphs.some(
      (number) => (source.infos[number - 1]?.speech.length ?? 0) > 0,
    );
    const omitted = isOmitted(first);
    const many = paragraphs.length > 1;
    const skip: IssueOption = {
      label: omitted ? '对，不用镜头' : many ? '这几段都不要' : '不要这一段',
      operations: [{ type: 'skip_paragraphs', paragraphs, skipped: true }],
    };
    const options: IssueOption[] = omitted ? [skip] : [];
    if (shot && scene) {
      const hasNarration = paragraphs.some((number) => narrationOf(source, number) !== '');
      options.push({
        label: hasNarration
          ? `接到镜头 ${numberOf(content, shot)} 的动作后面`
          : `加进镜头 ${numberOf(content, shot)}`,
        operations: [{ type: 'place_paragraphs', paragraphs, shotId: shot.id }],
      });
      const isBefore = (shot.paragraphs[0] ?? 0) > first;
      const at = scene.shots.indexOf(shot) - (isBefore ? 1 : 0);
      options.push({
        label: '单独做一个镜头',
        operations: [
          {
            type: 'add_shot',
            sceneId: scene.id,
            after: scene.shots[at]?.id ?? null,
            paragraphs,
          },
        ],
      });
    }
    if (!omitted) options.push(skip);
    return issue(
      `uncovered:${paragraphs.join(',')}`,
      'uncovered',
      omitted
        ? `模型认为这${many ? '几' : '一'}段不用镜头，对吗？`
        : many
          ? `有 ${paragraphs.length} 段原文没有镜头`
          : '有一段原文没有镜头',
      `第 ${describeRange(paragraphs)} 段：“${excerpt(words.join(''))}”${hasSpeech ? '，里面有台词' : ''}`,
      { paragraphs, options },
    );
  });
}

const describeRange = (numbers: number[]) =>
  numbers.length > 1 ? `${numbers[0]}–${numbers.at(-1)}` : `${numbers[0]}`;

// ---- 台词 ----

function checkLines({ source, content }: CheckInput): BreakdownIssue[] {
  const issues: BreakdownIssue[] = [];
  const shots = shotsOf(content);
  const covered = new Set(shots.flatMap((shot) => shot.paragraphs));
  const ask = (code: 'missing_line' | 'possible_line', paragraph: number, spans: SpeechSpan[]) => {
    const text = source.paragraphs[paragraph - 1] ?? '';
    const [first] = spans;
    const last = spans.at(-1);
    if (!first || !last) return;
    const words = spans.map((span) => text.slice(span.start, span.end)).join('');
    const shot = nearestShotOf(content, paragraph, first.start);
    const key = `${code}:${paragraph}:${first.start}-${last.end}`;
    const denied = content.notDialogue.includes(paragraph);
    const no = dismiss('不是台词', key);
    // 这个镜头装不下的留到下一次，会接着提醒。
    const room = Math.max(0, SHOT_LINES_MAX - (shot?.lines.length ?? 0));
    const operations = spans
      .flatMap((span) => splitLongSpan(text, span))
      .slice(0, room)
      .map(({ start, end }) => ({
        type: 'add_line' as const,
        shotId: shot?.id ?? '',
        paragraph,
        start,
        end,
        characterId: null,
      }));
    const yes: IssueOption[] = !shot
      ? []
      : operations.length > 0
        ? [{ label: `加进镜头 ${numberOf(content, shot)}`, operations }]
        : [
            {
              label: `镜头 ${numberOf(content, shot)} 的台词满了，先拆开`,
              edit: { kind: 'shot', id: shot.id },
            },
          ];
    issues.push(
      issue(
        key,
        code,
        denied
          ? '模型认为这不是台词，对吗？'
          : code === 'missing_line'
            ? '有一句台词没有人念'
            : '这一句是不是台词？',
        `第 ${paragraph} 段${first.speaker ? `，${first.speaker}` : ''}：“${excerpt(words)}”`,
        {
          paragraphs: [paragraph],
          shotIds: shot ? [shot.id] : [],
          options: denied ? [no, ...yes] : [...yes, no],
        },
      ),
    );
  };
  for (const paragraph of [...covered].sort((a, b) => a - b)) {
    // 一行里有几个人时，一个人一条，各加各的。
    const left = unplacedSpeech(source, content, paragraph);
    for (const own of Map.groupBy(left, ({ speaker, label }) => speaker ?? label).values()) {
      ask('missing_line', paragraph, own);
    }
    const info = source.infos[paragraph - 1];
    for (const span of info?.maybe ?? []) {
      if (!findOverlap(content, { paragraph, start: span.start, end: span.end })) {
        ask('possible_line', paragraph, [span]);
      }
    }
    if (info?.mixed) issues.push(askMixed(source, content, paragraph));
  }

  for (const shot of shots) {
    for (const line of shot.lines) {
      const spoken = spokenAt(source, line.paragraph, line);
      const words = excerpt(lineText(source, line));
      const where = { paragraphs: [line.paragraph], shotIds: [shot.id] };
      const assign = (character: DraftCharacter): IssueOption => ({
        label: `是${character.name}`,
        operations: [
          { type: 'edit_line', lineId: line.id, changes: { characterId: character.id } },
        ],
      });
      if (line.characterId === null) {
        issues.push(
          issue(
            `no_speaker:${line.id}`,
            'no_speaker',
            '这句台词是谁说的？',
            `镜头 ${numberOf(content, shot)}：“${words}”`,
            {
              ...where,
              blocking: true,
              options: [
                ...likelySpeakers(source, content, shot).map(assign),
                { label: '选别的角色', edit: { kind: 'line', id: line.id } },
              ],
            },
          ),
        );
        continue;
      }
      const now = content.characters.find((one) => one.id === line.characterId);
      if (now && !line.offscreen && !shot.cast.includes(now.id)) {
        issues.push(
          issue(
            `speaker_not_visible:${line.id}`,
            'speaker_not_visible',
            `${now.name}在说话，但不在画面里`,
            `镜头 ${numberOf(content, shot)}：“${words}”`,
            {
              ...where,
              options: [
                {
                  label: '改成画外音',
                  operations: [
                    { type: 'edit_line', lineId: line.id, changes: { offscreen: true } },
                  ],
                },
                {
                  label: `${now.name}也在画面里`,
                  operations: [addToCast(shot, now.id)],
                },
              ],
            },
          ),
        );
      }
      if (!spoken?.label || !now) continue;
      // “林晚看着顾北辰：”是林晚说的；改过称呼的，原文里还是旧称呼。
      const names = writtenNamesOf(now);
      if (names.includes(spoken.speaker ?? '') || speaksAs(spoken.label, names)) continue;
      const written = spoken.speaker
        ? (findWritten(content, spoken.speaker) ?? findByLabel(content, spoken.label))
        : undefined;
      if (written?.id === now.id) continue;
      const key = `speaker_differs:${line.id}:${line.characterId}`;
      const keep = dismiss(`就是${now.name}`, key);
      const back = written ? [{ ...assign(written), label: `改成${written.name}` }] : [];
      issues.push(
        issue(
          key,
          'speaker_differs',
          `原文写的是“${spoken.label}”，现在算${now.name}说的`,
          `镜头 ${numberOf(content, shot)}：“${words}”`,
          { ...where, options: spoken.sure ? [...back, keep] : [keep, ...back] },
        ),
      );
    }
  }
  return issues;
}

const addToCast = (shot: DraftShot, characterId: string): BreakdownOperation => ({
  type: 'edit_shot',
  shotId: shot.id,
  changes: { cast: [...shot.cast, characterId] },
});

/** 一行里好像有几个人说话，程序拿不准，用的是模型的分法，请主人看一眼。 */
function askMixed(
  source: ScriptSource,
  content: BreakdownContent,
  paragraph: number,
): BreakdownIssue {
  const lines = linesOf(content).filter((line) => line.paragraph === paragraph);
  const who = (id: string | null) =>
    content.characters.find((character) => character.id === id)?.name ?? '还不知道是谁';
  const now = lines.map((line) => `${who(line.characterId)}：“${excerpt(lineText(source, line))}”`);
  // 换了说话的人或分法，就再问一次。
  const key = `mixed_speakers:${paragraph}:${digest(lines.map((line) => `${line.start}-${line.characterId}`))}`;
  const shots = shotsOf(content).filter((shot) => shot.paragraphs.includes(paragraph));
  const [first] = lines;
  return issue(
    key,
    'mixed_speakers',
    `第 ${paragraph} 段好像有几个人说话，分得对吗？`,
    now.length > 0
      ? `现在是${now.join('；')}`
      : `“${excerpt(source.paragraphs[paragraph - 1] ?? '')}”`,
    {
      paragraphs: [paragraph],
      shotIds: shots.map((shot) => shot.id),
      options: [
        dismiss('对', key),
        ...(first ? [{ label: '改说话的人', edit: { kind: 'line' as const, id: first.id } }] : []),
      ],
    },
  );
}

/** 包含这一段的镜头里，最合适放这句台词的一个。 */
function nearestShotOf(content: BreakdownContent, paragraph: number, start: number) {
  const shots = shotsOf(content).filter((shot) => shot.paragraphs.includes(paragraph));
  const isAfter = (shot: DraftShot) =>
    shot.lines.some((line) => comparePlaces(line, { paragraph, start }) > 0);
  return shots.find(isAfter) ?? shots.at(-1);
}

// ---- 先后 ----

function checkOrder({ source, content }: CheckInput): BreakdownIssue[] {
  const issues: BreakdownIssue[] = [];
  const shots = shotsOf(content);
  let latest: { line: DraftLine; shot: DraftShot } | null = null;
  const disordered = new Set<string>();
  for (const shot of shots) {
    const [line] = shot.lines;
    if (line && latest && comparePlaces(latest.line, line) > 0) {
      disordered.add(shot.id);
      issues.push(askLineOrder({ source, content }, shot, line, latest));
    }
    const last = shot.lines.at(-1);
    if (last && (!latest || comparePlaces(latest.line, last) < 0)) latest = { line: last, shot };
  }

  // 没有台词的镜头看对应的原文。已经按台词提醒过的不重复。
  let previous: DraftShot | null = null;
  for (const shot of shots) {
    const [first] = shot.paragraphs;
    if (first === undefined) continue;
    const before = previous?.paragraphs[0] ?? 0;
    if (previous && first < before && !disordered.has(shot.id)) {
      const key = `shot_order:${shot.id}:${previous.id}`;
      issues.push(
        issue(
          key,
          'shot_order',
          `镜头 ${numberOf(content, shot)} 的先后和原文不同`,
          `它对应第 ${first} 段，却排在第 ${before} 段的镜头 ${numberOf(content, previous)} 后面`,
          {
            paragraphs: [first, before],
            shotIds: [shot.id, previous.id],
            options: [
              {
                label: '按原文的先后放回去',
                operations: [moveBefore(content, shot, (one) => (one.paragraphs[0] ?? 0) > first)],
              },
              dismiss('就按现在的先后', key),
            ],
          },
        ),
      );
      continue;
    }
    previous = shot;
  }
  return issues;
}

function askLineOrder(
  { source, content }: Pick<CheckInput, 'source' | 'content'>,
  shot: DraftShot,
  line: DraftLine,
  latest: { line: DraftLine; shot: DraftShot },
): BreakdownIssue {
  const { shot: previous } = latest;
  // 编号带上前后两句，挪到别的错位置时会重新提醒。
  const key = `line_order:${line.id}:${latest.line.id}`;
  // 两个镜头的台词互相交叉时，整个镜头怎么挪都不对，要挪的是后面那几句。
  const [first] = previous.lines;
  const later = previous.lines.filter((one) => comparePlaces(one, line) > 0);
  const isCrossed = first !== undefined && comparePlaces(first, line) < 0;
  const fix: IssueOption = isCrossed
    ? {
        label: `把后面 ${later.length} 句挪到镜头 ${numberOf(content, shot)}`,
        operations: later.map((one) => ({ type: 'move_line', lineId: one.id, shotId: shot.id })),
      }
    : {
        label: '按原文的先后放回去',
        operations: [
          moveBefore(content, shot, (one) =>
            one.lines.some((other) => comparePlaces(other, line) > 0),
          ),
        ],
      };
  return issue(
    key,
    'line_order',
    `镜头 ${numberOf(content, shot)} 的台词，先后和原文不同`,
    `“${excerpt(lineText(source, line))}”在原文里，排在镜头 ${numberOf(content, previous)} 的“${excerpt(lineText(source, latest.line))}”前面`,
    {
      paragraphs: [line.paragraph, latest.line.paragraph],
      shotIds: [shot.id, previous.id],
      options: [fix, dismiss('就按现在的先后', key)],
    },
  );
}

/** 移到第一个应该排在它后面的镜头的前面。 */
function moveBefore(
  content: BreakdownContent,
  shot: DraftShot,
  isLater: (other: DraftShot) => boolean,
): BreakdownOperation {
  const places = content.scenes.flatMap((scene) =>
    scene.shots.map((one, index) => ({ scene, one, index })),
  );
  const target = places.find(({ one }) => one !== shot && isLater(one));
  const before = target?.scene.shots.slice(0, target.index).filter((one) => one !== shot);
  return {
    type: 'move_shot',
    shotId: shot.id,
    sceneId: target?.scene.id ?? '',
    after: before?.at(-1)?.id ?? null,
  };
}

// ---- 场次标题 ----

/** 这一段上面最近的场次标题，写了地点的才算。 */
function headingOf({ infos }: ScriptSource, paragraph: number) {
  for (let index = paragraph - 1; index >= 0; index -= 1) {
    const heading = infos[index]?.heading;
    if (heading?.location) return { ...heading, paragraph: index + 1 };
  }
  return null;
}
const isSamePlace = (a: string, b: string) => a.includes(b) || b.includes(a);

/** 原文写了场次标题的，拿来和拆好的场对一遍；标题被放进镜头的，也问一声。 */
function checkHeadings({ source, content }: CheckInput): BreakdownIssue[] {
  const issues: BreakdownIssue[] = [];
  for (const [index, scene] of content.scenes.entries()) {
    const starts = scene.shots.flatMap((shot) => {
      const number = shot.paragraphs.find((one) => {
        const info = source.infos[one - 1];
        return info && needsShot(info);
      });
      const heading = number === undefined ? null : headingOf(source, number);
      return heading ? [{ shot, heading }] : [];
    });
    const [first] = starts;
    if (!first) continue;
    const changes = starts.filter(
      ({ heading }, at) => at > 0 && heading.paragraph !== starts[at - 1]?.heading.paragraph,
    );
    const where = {
      paragraphs: [first.heading.paragraph, ...changes.map(({ heading }) => heading.paragraph)],
      shotIds: [first.shot.id, ...changes.map(({ shot }) => shot.id)],
    };
    if (changes.length > 0) {
      const key = `scene_spans_headings:${scene.id}:${digest(where.shotIds)}`;
      issues.push(
        issue(
          key,
          'scene_spans_headings',
          `第 ${index + 1} 场包括了原文的几场`,
          `原文在这里有 ${changes.length + 1} 个场次标题：${[first, ...changes].map(({ heading }) => heading.location).join('、')}`,
          {
            ...where,
            options: [
              { label: '按标题分开', operations: splitByHeadings(content, scene, first, changes) },
              dismiss('就算一场', key),
            ],
          },
        ),
      );
      continue;
    }
    const { location } = first.heading;
    if (scene.location === '' || isSamePlace(scene.location, location)) continue;
    const key = `location_differs:${scene.id}:${scene.location}`;
    issues.push(
      issue(
        key,
        'location_differs',
        `第 ${index + 1} 场的地点和原文的标题不同`,
        `标题写的是${location}，现在是${scene.location}`,
        {
          ...where,
          options: [
            {
              label: `改成${location}`,
              operations: [{ type: 'edit_scene', sceneId: scene.id, changes: { location } }],
            },
            dismiss(`就是${scene.location}`, key),
          ],
        },
      ),
    );
  }

  for (const shot of shotsOf(content)) {
    for (const paragraph of shot.paragraphs) {
      const info = source.infos[paragraph - 1];
      if (!info || needsShot(info) || info.kind === 'divider') continue;
      const key = `format_in_shot:${shot.id}:${paragraph}`;
      issues.push(
        issue(
          key,
          'format_in_shot',
          `第 ${paragraph} 段像是${info.kind === 'cast' ? '人物表' : '标题'}，要不要留在镜头里？`,
          `“${excerpt(source.paragraphs[paragraph - 1] ?? '')}”，现在在镜头 ${numberOf(content, shot)}`,
          {
            paragraphs: [paragraph],
            shotIds: [shot.id],
            options: [
              {
                label: '拿出来',
                operations: [{ type: 'unplace_paragraph', paragraph, shotId: shot.id }],
              },
              dismiss('留着', key),
            ],
          },
        ),
      );
    }
  }
  return issues;
}

interface Start {
  shot: DraftShot;
  heading: SceneHeading;
}
/** 一次能按标题分开几处：每一处要两个操作，另外还有第一场自己的。剩下的会接着提醒。 */
const HEADINGS_AT_ONCE = Math.floor((OPERATIONS_MAX - 1) / 2);

/** 新的一场的编号依次分配，所以能提前写出来。 */
function splitByHeadings(
  content: BreakdownContent,
  scene: DraftScene,
  first: Start,
  changes: readonly Start[],
): BreakdownOperation[] {
  const describe = ({ heading }: Start, sceneId: string): BreakdownOperation => ({
    type: 'edit_scene',
    sceneId,
    changes: {
      location: heading.location,
      ...(heading.time ? { time: heading.time } : {}),
      ...(heading.setting ? { setting: heading.setting } : {}),
    },
  });
  return [
    ...(isSamePlace(scene.location, first.heading.location) && scene.location !== ''
      ? []
      : [describe(first, scene.id)]),
    ...changes
      .slice(0, HEADINGS_AT_ONCE)
      .flatMap((change, index): BreakdownOperation[] => [
        { type: 'split_scene', shotId: change.shot.id },
        describe(change, `scene${content.nextId + index}`),
      ]),
  ];
}

// ---- 动作 ----

/** 动作里写到了、同一段里却没有出场也没有说话的人。确认之后会挡住生成视频，所以先问。 */
function checkActions({ content, limits }: CheckInput): BreakdownIssue[] {
  const find = mentionFinder(content.characters.flatMap(namesOf));
  return content.scenes.flatMap((scene) =>
    groupSegments(scene.shots, limits).flatMap((group) => {
      const present = new Set(
        group.flatMap((shot) => [...shot.cast, ...shot.lines.map((line) => line.characterId)]),
      );
      return group.flatMap((shot) => {
        const words = [shot.action, ...shot.lines.map((line) => line.tone)].join('\n');
        const mentioned = find(words);
        const isInAction = (character: DraftCharacter) =>
          namesOf(character).some((name) => shot.action.includes(name));
        const absent = content.characters.filter(
          (character) =>
            !present.has(character.id) &&
            // 一个字的称呼多半是普通的字。
            namesOf(character).some((name) => mentioned.has(name) && !isSingleCharacter(name)),
        );
        return absent.map((character) => {
          const { id, name } = character;
          const where = isInAction(character) ? '动作' : '语气';
          return issue(
            `absent_in_action:${shot.id}:${id}`,
            'absent_in_action',
            `镜头 ${numberOf(content, shot)} 的${where}写到了${name}，但${name}没有出场`,
            `“${excerpt(where === '动作' ? shot.action : shot.lines.map((line) => line.tone).join('；'))}”。不处理的话，之后不能生成视频`,
            {
              paragraphs: shot.paragraphs,
              shotIds: [shot.id],
              options: [
                { label: `${name}也在画面里`, operations: [addToCast(shot, id)] },
                { label: `改${where}`, edit: { kind: 'shot', id: shot.id } },
              ],
            },
          );
        });
      });
    }),
  );
}

/** 原文这几段里提到的，和前后镜头里说话的，最多三个。 */
function likelySpeakers(source: ScriptSource, content: BreakdownContent, shot: DraftShot) {
  const shots = shotsOf(content);
  const index = shots.indexOf(shot);
  const names = mentionedNames(
    shot.paragraphs.map((number) => source.paragraphs[number - 1]).join('\n'),
    content.characters.flatMap(namesOf),
  );
  const nearby = [shots[index - 1], shots[index + 1]].flatMap((one) =>
    (one?.lines ?? []).map((line) => line.characterId),
  );
  const ids = new Set([
    ...content.characters
      .filter((character) => namesOf(character).some((name) => names.has(name)))
      .map((character) => character.id),
    ...shot.cast,
    ...nearby,
  ]);
  return content.characters.filter((character) => ids.has(character.id)).slice(0, 3);
}

// ---- 时长 ----

function checkDurations({ source, content, limits }: CheckInput): BreakdownIssue[] {
  return shotsOf(content).flatMap((shot) => {
    const number = numberOf(content, shot);
    const needed = neededMs(source, shot);
    const where = { paragraphs: shot.paragraphs, shotIds: [shot.id] };
    const resize = (label: string, durationMs: number): IssueOption => ({
      label,
      operations: [{ type: 'edit_shot', shotId: shot.id, changes: { durationMs } }],
    });
    const place = findSplit(source, shot);
    const split: IssueOption[] = place
      ? [{ label: '拆成两个镜头', operations: [{ type: 'split_shot', shotId: shot.id, ...place }] }]
      : [];
    const enough = Math.ceil(needed / 1000) * 1000;

    if (needed > shot.durationMs) {
      return issue(
        `speech_too_long:${shot.id}`,
        'speech_too_long',
        `镜头 ${number} 的台词念不完`,
        `大约要 ${seconds(needed)} 秒，镜头只有 ${seconds(shot.durationMs)} 秒`,
        {
          ...where,
          options: [
            ...(enough <= limits.maxMs ? [resize(`延长到 ${seconds(enough)} 秒`, enough)] : []),
            ...split,
          ],
        },
      );
    }
    if (shot.durationMs > limits.maxMs) {
      return issue(
        `over_limit:${shot.id}`,
        'over_limit',
        `镜头 ${number} 太长`,
        `有 ${seconds(shot.durationMs)} 秒，视频模型一次最多 ${seconds(limits.maxMs)} 秒`,
        { ...where, options: [resize(`改成 ${seconds(limits.maxMs)} 秒`, limits.maxMs), ...split] },
      );
    }
    const isShort = shot.durationMs < DRAFT_SHOT_MIN_MS;
    // 为了念完台词而延长的不用提醒。
    if (!isShort && shot.durationMs <= Math.max(DRAFT_SHOT_MAX_MS, enough)) return [];
    const wanted = isShort ? DRAFT_SHOT_MIN_MS : Math.max(DRAFT_SHOT_MAX_MS, enough);
    const key = `unusual_duration:${shot.id}:${shot.durationMs}`;
    return issue(
      key,
      'unusual_duration',
      `镜头 ${number} ${isShort ? '很短' : '比较长'}`,
      `现在是 ${seconds(shot.durationMs)} 秒，建议 ${seconds(DRAFT_SHOT_MIN_MS)}–${seconds(DRAFT_SHOT_MAX_MS)} 秒`,
      {
        ...where,
        options: [resize(`改成 ${seconds(wanted)} 秒`, wanted), dismiss('就用这个时长', key)],
      },
    );
  });
}

/** 每个生成段的总时长，要够长，而且是整秒。 */
function checkSegments({ content, limits }: CheckInput): BreakdownIssue[] {
  return content.scenes.flatMap((scene) =>
    groupSegments(scene.shots, limits).flatMap((group) => {
      const total = group.reduce((sum, shot) => sum + shot.durationMs, 0);
      const last = group.at(-1);
      if (!last || total > limits.maxMs) return [];
      const wanted = Math.max(limits.minMs, Math.ceil(total / limits.stepMs) * limits.stepMs);
      if (wanted === total) return [];
      const durationMs = last.durationMs + wanted - total;
      const which =
        group.length > 1
          ? `镜头 ${group.map((shot) => numberOf(content, shot)).join('、')} 合起来`
          : `镜头 ${numberOf(content, last)} `;
      const isShort = total < limits.minMs;
      const code = isShort ? 'too_short' : 'uneven_duration';
      return issue(
        `${code}:${last.id}`,
        code,
        isShort ? `${which}太短` : `${which}不是整秒`,
        isShort
          ? `只有 ${seconds(total)} 秒，视频模型一次至少生成 ${seconds(limits.minMs)} 秒`
          : `是 ${seconds(total)} 秒，视频模型只能生成整秒`,
        {
          shotIds: group.map((shot) => shot.id),
          paragraphs: last.paragraphs,
          options: [
            {
              label: `把镜头 ${numberOf(content, last)} 改成 ${seconds(durationMs)} 秒`,
              operations: [{ type: 'edit_shot', shotId: last.id, changes: { durationMs } }],
            },
          ],
        },
      );
    }),
  );
}

// ---- 角色 ----

export type KnownCharacter = KnownSettings['characters'][number];

/** 作品里用着这个角色某个称呼或别名的人。同一部作品里不会有两个人共用一个叫法，所以同名就是同一个人。 */
export function matchKnown(known: KnownSettings, character: DraftCharacter): KnownCharacter[] {
  const names = namesOf(character);
  return known.characters.filter(({ name, aliases }) =>
    [name, ...aliases].some((one) => names.includes(one)),
  );
}

/** 这些称呼虽然同字，但几乎不会是人名。 */
const COMMON_WORDS = new Set(
  '老师 老人 老板 老天 老大 小心 小时 小声 小孩 小雨 小雪 小路 小店 阿姨'.split(' '),
);
const PREFIXES = '阿小老';

/** 像是同一个人：一个是另一个的名字部分，例如林小雨和小雨；或者只差前面的“阿”“小”“老”。 */
function looksSame(a: string, b: string): boolean {
  if (isGivenName(a, b) || isGivenName(b, a)) return true;
  const bare = (name: string) => {
    const characters = [...name];
    const isShort = characters.length === 2 && PREFIXES.includes(characters[0] ?? '');
    return isShort ? characters[1] : null;
  };
  const [one, other] = [bare(a), bare(b)];
  if (one && other) return one === other;
  return (one !== null && b.endsWith(one ?? '')) || (other !== null && a.endsWith(other ?? ''));
}
/** short 是 full 去掉姓：林小雨、小雨。 */
const isGivenName = (full: string, short: string) =>
  [...short].length >= 2 && full.endsWith(short) && full.length - short.length <= 2;

function checkCharacters({ source, content, known }: CheckInput): BreakdownIssue[] {
  const issues: BreakdownIssue[] = [];
  const all = content.characters.flatMap(namesOf);
  const places = placesOf(source, all);
  const alone = standaloneNames(source);
  const describe = (name: string) => {
    const paragraphs = places.get(name) ?? [];
    return paragraphs.length === 0
      ? `原文里没有“${name}”`
      : `“${name}”在原文第 ${paragraphs.slice(0, 5).join('、')} 段出现${paragraphs.length > 5 ? `，一共 ${paragraphs.length} 段` : ''}`;
  };

  for (const character of content.characters) {
    const { id, name } = character;
    for (const alias of character.aliases.filter((one) => !one.confirmed)) {
      // 两个称呼都单独说过话、或都在人物表里，很可能是两个人，合错了台词都会记错。
      const blocking = alone.has(alias.name) && alone.has(name);
      const consequence = blocking
        ? '两个称呼都单独出现过，请先确认'
        : `不处理的话，记成${name}的别名`;
      issues.push(
        issue(
          `alias_unconfirmed:${id}:${alias.name}`,
          'alias_unconfirmed',
          `“${alias.name}”是不是${name}？`,
          `${describe(alias.name)}。${consequence}`,
          {
            names: [alias.name],
            blocking,
            paragraphs: places.get(alias.name) ?? [],
            options: [
              {
                label: '是，记成别名',
                operations: [{ type: 'add_alias', characterId: id, alias: alias.name }],
              },
              {
                label: '不是，是另一个人',
                operations: [{ type: 'separate_alias', characterId: id, alias: alias.name }],
              },
            ],
          },
        ),
      );
    }

    const key = nameKey(name);
    if ((places.get(name) ?? []).length === 0) {
      issues.push(
        issue(key, 'name_not_in_script', `原文里没有“${name}”`, '这个称呼可能是模型自己起的', {
          options: [{ label: '改称呼', edit: { kind: 'character', id } }, dismiss('就用这个', key)],
        }),
      );
    }
    issues.push(...checkKnown(character, matchKnown(known, character)));
  }
  issues.push(...askSameNames(content, known));

  for (const [index, one] of content.characters.entries()) {
    for (const other of content.characters.slice(index + 1)) {
      if (!looksSame(one.name, other.name)) continue;
      const [main, extra] =
        [...one.name].length >= [...other.name].length ? [one, other] : [other, one];
      const key = differentKey(one.name, other.name);
      issues.push(
        issue(
          key,
          'maybe_same_person',
          `“${extra.name}”是不是${main.name}？`,
          `${describe(extra.name)}。不处理的话，算两个角色`,
          {
            names: [extra.name],
            paragraphs: places.get(extra.name) ?? [],
            options: [
              {
                label: '是，记成别名',
                operations: [{ type: 'merge_characters', from: extra.id, into: main.id }],
              },
              dismiss('不是，是另一个人', key),
            ],
          },
        ),
      );
    }
  }
  return [...issues, ...findUnlistedNames(source, content)];
}

/** 原文里有、但没有列出来的叫法，例如角色是“阿栀”，原文里还写了“小栀”。 */
function findUnlistedNames(source: ScriptSource, content: BreakdownContent): BreakdownIssue[] {
  const all = content.characters.flatMap(writtenNamesOf);
  return content.characters.flatMap((character) => {
    const last = [...character.name].at(-1) ?? '';
    if ([...character.name].length < 2 || !/\p{Script=Han}/u.test(last)) return [];
    const candidates = [...PREFIXES]
      .map((prefix) => prefix + last)
      .filter(
        (name) =>
          !all.includes(name) &&
          !COMMON_WORDS.has(name) &&
          !content.dismissed.includes(differentKey(character.name, name)),
      );
    return candidates.flatMap((name) => {
      if (!source.paragraphs.some((text) => text.includes(name))) return [];
      const find = mentionFinder([...all, name]);
      const paragraphs = source.paragraphs.flatMap((text, index) =>
        text.includes(name) && find(text).has(name) ? [index + 1] : [],
      );
      if (paragraphs.length === 0) return [];
      const key = `maybe_alias:${character.id}:${name}`;
      return issue(
        key,
        'maybe_alias',
        `“${name}”是不是${character.name}？`,
        `在原文第 ${paragraphs.slice(0, 5).join('、')} 段出现`,
        {
          names: [name],
          paragraphs,
          options: [
            {
              label: '是，记成别名',
              operations: [{ type: 'add_alias', characterId: character.id, alias: name }],
            },
            {
              label: '不是，是另一个人',
              // 说过是两个人之后，不再问他们是不是同一个人。
              operations: [
                { type: 'add_character', name },
                { type: 'dismiss', key: differentKey(character.name, name) },
              ],
            },
            dismiss('不是人名', key),
          ],
        },
      );
    });
  });
}

/**
 * 每个名字写在原文的哪几段。“小雨”不算写在“林小雨”里的；但只出现在更长的名字里时也算有，
 * 不能说“原文里没有”。
 */
function placesOf({ paragraphs }: ScriptSource, names: readonly string[]): Map<string, number[]> {
  const mentioned = paragraphs.map(mentionFinder(names));
  const where = (matches: (text: string, index: number) => boolean) =>
    paragraphs.flatMap((text, index) => (matches(text, index) ? [index + 1] : []));
  return new Map(
    names.map((name) => {
      const alone = where((_, index) => mentioned[index]?.has(name) ?? false);
      return [name, alone.length > 0 ? alone : where((text) => text.includes(name))];
    }),
  );
}

/** 单独说过话，或者写在人物表里的称呼。 */
function standaloneNames({ infos }: ScriptSource): Set<string> {
  return new Set(
    infos.flatMap(({ names, speech }) => [...names, ...speech.map(({ label }) => label)]),
  );
}

/** 称呼完全相同的都是同一个人，合成一条问，不然每一集都要一个个点。 */
function askSameNames(content: BreakdownContent, known: KnownSettings): BreakdownIssue[] {
  const same = content.characters.flatMap((character) => {
    const matches = matchKnown(known, character);
    const [match] = matches;
    return match && matches.length === 1 && match.name === character.name && !match.disabled
      ? [{ character, match }]
      : [];
  });
  if (same.length === 0) return [];
  const names = same.map(({ character }) => character.name);
  const key = `known_character:${digest(same.map(({ match }) => match.id))}`;
  const looks = same.flatMap(({ character, match }) => {
    const usable = match.looks.filter((look) => !look.disabled);
    const chosen = chooseLook(character, match);
    return usable.length > 1 && chosen && character.lookId === null
      ? [`${match.name}用“${chosen.name}”`]
      : [];
  });
  return [
    issue(
      key,
      'known_character',
      same.length > 1 ? `这 ${same.length} 个角色作品里已经有了` : `作品里已经有“${names[0]}”`,
      `${names.length > 1 ? `${names.join('、')}。` : ''}按同一个人处理；不是同一个人的，请改称呼${looks.length > 0 ? `。有几个造型的：${looks.join('，')}` : ''}`,
      {
        options: [
          dismiss(same.length > 1 ? '都是同一个人' : '是同一个人', key),
          ...same.slice(0, 6).map(({ character }) => ({
            label: `改${character.name}`,
            edit: { kind: 'character' as const, id: character.id },
          })),
        ],
      },
    ),
  ];
}

function checkKnown(character: DraftCharacter, matches: KnownCharacter[]): BreakdownIssue[] {
  const { id, name } = character;
  const rename: IssueOption = { label: '改称呼', edit: { kind: 'character', id } };
  const [match, other] = matches;
  if (!match) {
    return character.aliases.length > ALIASES_MAX ? [tooManyAliases(character)] : [];
  }
  if (other) {
    return [
      issue(
        `known_conflict:${id}`,
        'known_conflict',
        `“${name}”对上了作品里的两个角色`,
        `${matches.map((one) => one.name).join('和')}都用着它的称呼或别名。请改掉其中一个叫法`,
        { blocking: true, options: [rename] },
      ),
    ];
  }
  const issues: BreakdownIssue[] = [];
  if (match.disabled) {
    issues.push(
      issue(
        `character_disabled:${id}`,
        'character_disabled',
        `作品里的“${match.name}”已停用`,
        '请先在设定里恢复，或者给这个角色换一个称呼',
        { blocking: true, options: [rename] },
      ),
    );
  }
  if (new Set([...match.aliases, ...addedAliases(character, match)]).size > ALIASES_MAX) {
    issues.push(tooManyAliases(character));
  }
  // 称呼完全相同的合在一起问，见 askSameNames。
  if (match.name === name) return issues;
  const key = `known_character:${id}:${match.id}`;
  const looks = match.looks.filter((look) => !look.disabled);
  const chosen = chooseLook(character, match);
  issues.push(
    issue(
      key,
      'known_character',
      `“${name}”就是作品里的${match.name}`,
      `同一部作品里不能有两个人共用一个叫法，所以按同一个人处理。如果不是同一个人，请改称呼${looks.length > 1 && chosen && character.lookId === null ? `。有几个造型，用“${chosen.name}”` : ''}`,
      { options: [dismiss('是同一个人', key), rename] },
    ),
  );
  return issues;
}

const tooManyAliases = ({ id, name }: DraftCharacter) =>
  issue(
    `too_many_aliases:${id}`,
    'too_many_aliases',
    `${name}的别名太多`,
    `一个角色最多 ${ALIASES_MAX} 个别名`,
    { blocking: true, options: [{ label: '修改', edit: { kind: 'character', id } }] },
  );

/** 对上已有角色时，要给他新加哪些别名。 */
export function addedAliases(character: DraftCharacter, match: KnownCharacter): string[] {
  const existing = new Set([match.name, ...match.aliases]);
  return namesOf(character).filter((name) => !existing.has(name));
}

/** 已有的角色用哪个造型：主人选的，没有选就用最早的、没有停用的。都不能用时为 undefined。 */
export function chooseLook(character: DraftCharacter, match: KnownCharacter) {
  const looks = match.looks.filter((look) => !look.disabled);
  return looks.find((look) => look.id === character.lookId) ?? looks[0];
}

// ---- 地点 ----

function checkLocations({ source, content, known }: CheckInput): BreakdownIssue[] {
  const unnamed = content.scenes.flatMap((scene, index) =>
    scene.location !== ''
      ? []
      : issue(
          `no_location:${scene.id}`,
          'no_location',
          `第 ${index + 1} 场在哪里？`,
          '原文没有写明地点，请填写',
          {
            blocking: true,
            shotIds: scene.shots.map((shot) => shot.id),
            options: [
              ...locationsOf(content)
                .slice(0, 3)
                .map((location) => ({
                  label: `在${location}`,
                  operations: [
                    { type: 'edit_scene' as const, sceneId: scene.id, changes: { location } },
                  ],
                })),
              { label: '填写地点', edit: { kind: 'scene', id: scene.id } },
            ],
          },
        ),
  );
  const named = locationsOf(content).flatMap((location) => {
    const scene = content.scenes.find((one) => one.location === location);
    const rename: IssueOption = { label: '改名称', edit: { kind: 'scene', id: scene?.id ?? '' } };
    const existing = known.locations.find((one) => one.name === location);
    if (existing?.disabled) {
      return issue(
        `location_disabled:${location}`,
        'location_disabled',
        `作品里的地点“${location}”已停用`,
        '请先在设定里恢复，或者换一个名称',
        { blocking: true, options: [rename] },
      );
    }
    if (existing || source.paragraphs.some((text) => text.includes(location))) return [];
    const key = `location:${location}`;
    return issue(
      key,
      'location_not_in_script',
      `原文里没有“${location}”这个地点`,
      '可能是模型按内容起的名称',
      { options: [dismiss('就用这个', key), rename] },
    );
  });
  return [...unnamed, ...named];
}
