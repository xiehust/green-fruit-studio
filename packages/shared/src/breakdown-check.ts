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
  groupSegments,
  lineText,
  locationsOf,
  namesOf,
  neededMs,
  type OmitReason,
  OPERATION_PARAGRAPHS_MAX,
  OPERATIONS_MAX,
  type SegmentLimits,
  shotsOf,
  writtenNamesOf,
} from './breakdown.ts';
import {
  differentKey,
  findSplit,
  linesByParagraph,
  nameKey,
  speakerLabels,
  splitLongSpan,
  spokenInAction,
  unspokenIn,
  unsureLabels,
} from './breakdown-edit.ts';
import { hasOnlyKnownWords, readStandardHeading, type SceneHeading } from './scene-heading.ts';
import {
  asidesIn,
  hasWord,
  labelBefore,
  mentionedNames,
  mentionFinder,
  parseEpisodeHeading,
  possibleSpeech,
  type ScriptSource,
  type Span,
  without,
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
  | 'without_shot'
  | 'missing_line'
  | 'possible_line'
  | 'not_dialogue'
  | 'aside_in_line'
  | 'outside_quotes'
  | 'line_order'
  | 'shot_order'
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
  | 'too_many_aliases'
  | 'left_in_action';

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
  /** 还没有去处的那几个字，原样列出来。 */
  words?: string[];
  /** 几种办法都可能对，程序没有倾向，界面不要突出其中一个。 */
  undecided?: boolean;
  /** 合在一起问的每一段，可以单独改。 */
  items?: IssueItem[];
}
export interface IssueItem {
  paragraph: number;
  /** 整段原文。 */
  text: string;
  /** 只问其中几处时，是哪几处。 */
  words?: string[];
  /** 模型为什么不拍这一段。问是不是台词时没有。 */
  why: OmitReason | null;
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
function excerpt(text: string, max = 24): string {
  const characters = [...text.trim()];
  return characters.length > max
    ? `${characters.slice(0, max - 2).join('')}……`
    : characters.join('');
}

// ---- 场和镜头 ----

function checkShape({ source, content }: CheckInput): BreakdownIssue[] {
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
  return [...scenes, ...shots, ...checkLeftover(source, content)];
}

/** 拿走原文时，动作里像是写着它、又拿不准，所以没有动的。 */
function checkLeftover(source: ScriptSource, content: BreakdownContent): BreakdownIssue[] {
  return shotsOf(content).flatMap((shot) => {
    const { leftover = [] } = shot;
    if (leftover.length === 0) return [];
    const spoken = leftover.flatMap((number) => spokenInAction(source, shot, number));
    const labels = leftover.flatMap((number) => unsureLabels(source, content, shot, number));
    const taken = leftover.filter(
      (number) =>
        spokenInAction(source, shot, number).length === 0 &&
        unsureLabels(source, content, shot, number).length === 0,
    );
    const words = taken.map((number) => source.paragraphs[number - 1] ?? '').join('');
    const what = [
      ...(taken.length > 0 ? [`第 ${taken.join('、')} 段：“${excerpt(words)}”`] : []),
      ...(spoken.length > 0 ? [`已经是台词的${quoted(spoken.map((one) => excerpt(one)))}`] : []),
      ...(labels.length > 0 ? [`台词前面的${quoted(labels.map((one) => excerpt(one)))}`] : []),
    ].join('；');
    const title =
      taken.length > 0
        ? '动作里可能还写着拿走的原文'
        : spoken.length > 0
          ? '动作里可能还写着台词'
          : '动作里留着台词前面的几个字';
    const reason =
      taken.length + spoken.length > 0
        ? '分不清是照抄的还是你写的，所以没有去掉'
        : '分不清是动作还是称呼，所以没有去掉';
    const key = `left_in_action:${shot.id}:${digest([...taken.map(String), ...spoken, ...labels])}`;
    return issue(
      key,
      'left_in_action',
      `镜头 ${numberOf(content, shot)} 的${title}，请看一下`,
      `${what}。${reason}`,
      {
        shotIds: [shot.id],
        paragraphs: leftover,
        options: [
          { label: '改写动作', edit: { kind: 'shot', id: shot.id } },
          dismiss('不用改', key),
        ],
      },
    );
  });
}

// ---- 原文的去处 ----

/** 有字、又没有放进任何镜头、也没有标成“不要”的段落。模型写明不用拍的也在里面。 */
function unplacedParagraphs({ paragraphs }: ScriptSource, content: BreakdownContent): number[] {
  const placed = new Set([
    ...content.skipped,
    ...shotsOf(content).flatMap((shot) => shot.paragraphs),
  ]);
  return paragraphs.flatMap((text, index) =>
    hasWord(text) && !placed.has(index + 1) ? [index + 1] : [],
  );
}

/** 冒号前面整个就是模型自己列出的一个角色，几乎肯定是他在说话。 */
const isNamedSpeech = ({ paragraphs, shapes }: ScriptSource, content: BreakdownContent) => {
  const names = new Set(content.characters.flatMap(namesOf));
  return (paragraph: number) => {
    const [after = 0] = shapes[paragraph - 1]?.colons ?? [];
    return names.has(labelBefore(paragraphs[paragraph - 1] ?? '', 0, after)?.label ?? '');
  };
};

/** 没有镜头，模型也没有说为什么的段落。模型说不用拍、其实是角色在说话的也算，不和标题混在一起问。 */
export function uncoveredParagraphs(source: ScriptSource, content: BreakdownContent): number[] {
  const isSpeech = isNamedSpeech(source, content);
  const described = new Set(
    content.withoutShot.map((one) => one.paragraph).filter((number) => !isSpeech(number)),
  );
  return unplacedParagraphs(source, content).filter((number) => !described.has(number));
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

/** 和前面的镜头之间隔着场次标题时，这一段是后一场的开头。返回后一场，没有隔着时返回 undefined。 */
function nextScene(
  source: ScriptSource,
  content: BreakdownContent,
  paragraph: number,
): DraftScene | undefined {
  const placed = new Set(shotsOf(content).flatMap((shot) => shot.paragraphs));
  const titled = new Set(
    content.withoutShot.filter(({ why }) => why === 'heading').map((one) => one.paragraph),
  );
  for (let number = paragraph - 1; number >= 1; number -= 1) {
    if (placed.has(number)) return undefined;
    if (!titled.has(number) && !readStandardHeading(source.paragraphs[number - 1] ?? '')) continue;
    const scene = sceneFinder(content)(paragraph);
    // 后一场是从这一段后面开始的，才轮到它放在最前。
    const isBefore = scene?.shots.every((shot) => (shot.paragraphs[0] ?? 0) > paragraph);
    return isBefore ? scene : undefined;
  }
  return undefined;
}

/** 把一段原文放进镜头的几种办法。 */
function placements(
  source: ScriptSource,
  content: BreakdownContent,
  paragraphs: number[],
): IssueOption[] {
  const [first = 1] = paragraphs;
  const next = nextScene(source, content, first);
  const shot = next?.shots[0] ?? nearestShot(content, first);
  const scene = content.scenes.find((one) => shot && one.shots.includes(shot));
  if (!shot || !scene) return [];
  // 单独的一个排在最后一个从更前面开始的镜头后面，先后才和原文一样。
  const places = content.scenes.flatMap((one) => one.shots.map((own) => ({ scene: one, own })));
  const last = next
    ? { scene: next, own: null }
    : places.findLast(({ own }) => (own.paragraphs[0] ?? first) < first);
  return [
    {
      label: `放进镜头 ${numberOf(content, shot)}`,
      operations: [{ type: 'place_paragraphs', paragraphs, shotId: shot.id }],
    },
    {
      label: '单独做一个镜头',
      operations: [
        {
          type: 'add_shot',
          sceneId: last?.scene.id ?? scene.id,
          after: last?.own?.id ?? null,
          paragraphs,
        },
      ],
    },
  ];
}

function checkCoverage({ source, content }: CheckInput): BreakdownIssue[] {
  // 连在一起的几段一起问，不用一段一段点。
  const groups: number[][] = [];
  const isBetween = (from: number, to: number) =>
    source.paragraphs.slice(from, to - 1).every((text) => !hasWord(text));
  for (const number of uncoveredParagraphs(source, content)) {
    const last = groups.at(-1);
    const previous = last?.at(-1);
    if (
      last &&
      last.length < OPERATION_PARAGRAPHS_MAX &&
      previous !== undefined &&
      isBetween(previous, number)
    )
      last.push(number);
    else groups.push([number]);
  }
  const uncovered = groups.map((paragraphs) => {
    const words = paragraphs.map((number) => source.paragraphs[number - 1] ?? '');
    const many = paragraphs.length > 1;
    return issue(
      `uncovered:${digest(paragraphs.map(String))}`,
      'uncovered',
      many ? `有 ${paragraphs.length} 段原文没有镜头` : '有一段原文没有镜头',
      `第 ${describeRange(paragraphs)} 段：“${excerpt(words.join(''))}”`,
      {
        paragraphs,
        words,
        options: [
          ...placements(source, content, paragraphs),
          {
            label: many ? '这几段都不要' : '不要这一段',
            operations: [{ type: 'skip_paragraphs', paragraphs, skipped: true }],
          },
        ],
      },
    );
  });
  return [...uncovered, ...askWithoutShot(source, content)];
}

/** 模型写明不用拍的段落，合成一条问。标题和人物表里的字都已经记下来的，不用再看。 */
function askWithoutShot(source: ScriptSource, content: BreakdownContent): BreakdownIssue[] {
  const uncovered = new Set(uncoveredParagraphs(source, content));
  const unplaced = new Set(
    unplacedParagraphs(source, content).filter((number) => !uncovered.has(number)),
  );
  const names = content.characters.flatMap(namesOf);
  const sceneAt = sceneFinder(content);
  const omitted = content.withoutShot.filter(({ paragraph, why }) => {
    const text = source.paragraphs[paragraph - 1] ?? '';
    if (!unplaced.has(paragraph)) return false;
    if (why === 'title') return parseEpisodeHeading(text) === null;
    if (why !== 'heading' && why !== 'cast') return true;
    const scene = sceneAt(paragraph);
    const places = scene ? [scene.location, scene.time] : [];
    return !hasOnlyKnownWords(text, { places, names });
  });
  const paragraphs = omitted
    .map((one) => one.paragraph)
    .sort((a, b) => a - b)
    .slice(0, OPERATION_PARAGRAPHS_MAX);
  if (paragraphs.length === 0) return [];
  const [first = 1] = paragraphs;
  const whyOf = new Map(omitted.map(({ paragraph, why }) => [paragraph, why]));
  return [
    issue(
      `without_shot:${digest(paragraphs.map(String))}`,
      'without_shot',
      `模型认为有 ${paragraphs.length} 段不用拍，对吗？`,
      paragraphs.length > 1
        ? `第 ${paragraphs.slice(0, 5).join('、')} 段${paragraphs.length > 5 ? '等' : ''}，点开看是哪些`
        : `第 ${first} 段：“${excerpt(source.paragraphs[first - 1] ?? '')}”`,
      {
        paragraphs,
        options: [
          {
            label: '对，都不用拍',
            operations: [{ type: 'skip_paragraphs', paragraphs, skipped: true }],
          },
        ],
        items: paragraphs.map((paragraph) => ({
          paragraph,
          text: source.paragraphs[paragraph - 1] ?? '',
          why: whyOf.get(paragraph) ?? 'note',
          options: placements(source, content, [paragraph]),
        })),
      },
    ),
  ];
}

/** 这一段后面最近的镜头在哪一场，标题说的就是那一场。 */
function sceneFinder(content: BreakdownContent): (paragraph: number) => DraftScene | undefined {
  const starts = content.scenes
    .flatMap((scene) =>
      scene.shots.flatMap((shot) => shot.paragraphs.map((paragraph) => ({ paragraph, scene }))),
    )
    .sort((a, b) => a.paragraph - b.paragraph);
  return (paragraph) => starts.find((one) => one.paragraph > paragraph)?.scene;
}

const describeRange = (numbers: number[]) =>
  numbers.length > 1 ? `${numbers[0]}–${numbers.at(-1)}` : `${numbers[0]}`;

// ---- 台词 ----

/** 没有去处的几处，原样写出来。 */
const quoted = (words: readonly string[]) =>
  words.map((one) => `“${excerpt(one, 200)}”`).join('、');

/** 把没有人念的字加成台词，放在最合适的镜头里。 */
function addSpeech(
  source: ScriptSource,
  content: BreakdownContent,
  paragraph: number,
  spans: readonly Span[],
): IssueOption {
  const text = source.paragraphs[paragraph - 1] ?? '';
  const shot = nearestShotOf(content, paragraph, spans[0]?.start ?? 0);
  // 这个镜头装不下的留到下一次，会接着提醒。
  const room = Math.max(0, SHOT_LINES_MAX - (shot?.lines.length ?? 0));
  const operations = spans
    .flatMap((span) => without([span], source.shapes[paragraph - 1]?.asides ?? []))
    .filter((span) => hasWord(text.slice(span.start, span.end)))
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
  const number = shot ? numberOf(content, shot) : 0;
  return operations.length > 0
    ? { label: `加进镜头 ${number}`, operations }
    : { label: `镜头 ${number} 的台词满了，先拆开`, edit: { kind: 'shot', id: shot?.id ?? '' } };
}

/** 问一段里还没有人念的字。 */
function askSpeech(
  source: ScriptSource,
  content: BreakdownContent,
  code: 'missing_line' | 'possible_line',
  paragraph: number,
  spans: readonly Span[],
): BreakdownIssue {
  const text = source.paragraphs[paragraph - 1] ?? '';
  const words = spans.map((span) => text.slice(span.start, span.end));
  const shot = nearestShotOf(content, paragraph, spans[0]?.start ?? 0);
  const key = `${code}:${paragraph}:${digest(spans.map(({ start, end }) => `${start}-${end}`))}`;
  const isPossible = code === 'possible_line';
  const add = addSpeech(source, content, paragraph, spans);
  return issue(
    key,
    code,
    isPossible ? '这一句是不是台词？' : '这几个字没有人念，对吗？',
    `第 ${paragraph} 段：${quoted(words)}`,
    {
      paragraphs: [paragraph],
      shotIds: shot ? [shot.id] : [],
      words,
      options: [
        isPossible && 'operations' in add ? { ...add, label: `是，${add.label}` } : add,
        dismiss(isPossible ? '不是台词' : '对，不用念', key),
      ],
    },
  );
}

/** 模型认为没有人说的那些字，合成一条问，每段可以单独加成台词。 */
function askDenied(
  source: ScriptSource,
  content: BreakdownContent,
  denied: readonly { paragraph: number; spans: Span[] }[],
): BreakdownIssue[] {
  const items = denied.slice(0, OPERATION_PARAGRAPHS_MAX).map(({ paragraph, spans }) => {
    const text = source.paragraphs[paragraph - 1] ?? '';
    const words = spans.map(({ start, end }) => text.slice(start, end));
    const options = [addSpeech(source, content, paragraph, spans)];
    return { paragraph, text, words, why: null, options };
  });
  const [first] = items;
  if (!first) return [];
  const places = denied.map(
    ({ paragraph, spans }) =>
      `${paragraph}:${spans.map(({ start, end }) => `${start}-${end}`).join()}`,
  );
  const key = `not_dialogue:${digest(places)}`;
  const paragraphs = items.map((item) => item.paragraph);
  return [
    issue(
      key,
      'not_dialogue',
      items.length > 1
        ? `模型认为这 ${items.length} 段里的字不是台词，对吗？`
        : '模型认为这几个字不是台词，对吗？',
      items.length > 1
        ? `第 ${paragraphs.slice(0, 5).join('、')} 段${paragraphs.length > 5 ? '等' : ''}，点开看是哪些`
        : `第 ${first.paragraph} 段：${quoted(first.words)}`,
      { paragraphs, options: [dismiss('对，都不是台词', key)], items },
    ),
  ];
}

function checkLines({ source, content }: CheckInput): BreakdownIssue[] {
  const issues: BreakdownIssue[] = [];
  const shots = shotsOf(content);
  const lines = linesByParagraph(content);
  const covered = new Set(shots.flatMap((shot) => shot.paragraphs));
  const denied = new Set(content.notDialogue);
  const deniedSpans: { paragraph: number; spans: Span[] }[] = [];
  const isSpeech = isNamedSpeech(source, content);
  for (const paragraph of [...covered].sort((a, b) => a - b)) {
    const shape = source.shapes[paragraph - 1];
    const own = lines.get(paragraph) ?? [];
    const text = source.paragraphs[paragraph - 1] ?? '';
    const code = own.length > 0 ? 'missing_line' : 'possible_line';
    const spans =
      own.length > 0
        ? unspokenIn(source, content, paragraph, own)
        : shape
          ? possibleSpeech(text, shape)
          : [];
    if (spans.length === 0) continue;
    // 模型写明不是台词的合成一条问。冒号前面整个就是它自己列出的角色时，单独问。
    if (denied.has(paragraph) && (own.length > 0 || !isSpeech(paragraph))) {
      deniedSpans.push({ paragraph, spans });
    } else issues.push(askSpeech(source, content, code, paragraph, spans));
  }
  issues.push(...askDenied(source, content, deniedSpans));

  const labels = speakerLabels(source, content);
  for (const shot of shots) {
    for (const line of shot.lines) {
      const label = labels.get(line.id) ?? '';
      const named = content.characters.find((one) => namesOf(one).includes(label));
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
                ...likelySpeakers(source, content, shot, named).map(assign),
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
      const aside = askAside(source, content, shot, line);
      if (aside) issues.push(aside);
      // 冒号前面整个就是另一个角色的称呼时才问。写着别的字的，听模型的。
      if (!now || !named || named.id === now.id) continue;
      const key = `speaker_differs:${line.id}:${line.characterId}`;
      issues.push(
        issue(
          key,
          'speaker_differs',
          `这句是${named.name}说的，还是${now.name}说的？`,
          `原文写的是“${label}：”，模型说是${now.name}。镜头 ${numberOf(content, shot)}：“${words}”`,
          { ...where, undecided: true, options: [assign(named), dismiss(`是${now.name}`, key)] },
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

/** 台词里有括号，或者引号外面还有字：多半是动作，念出来就错了；也可能就是要念的，所以两种都给。 */
function askAside(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  line: DraftLine,
): BreakdownIssue | null {
  const text = source.paragraphs[line.paragraph - 1] ?? '';
  const shape = source.shapes[line.paragraph - 1];
  if (!shape) return null;
  const found = asidesIn(text, shape, line);
  if (!found) return null;
  const { spoken, hasAside } = found;
  const code = hasAside ? 'aside_in_line' : 'outside_quotes';
  const key = `${code}:${line.id}`;
  const { characterId } = line;
  return issue(
    key,
    code,
    hasAside ? '括号里的字也要念出来吗？' : '引号外的字也要念出来吗？',
    `镜头 ${numberOf(content, shot)}：“${excerpt(lineText(source, line), 200)}”`,
    {
      paragraphs: [line.paragraph],
      shotIds: [shot.id],
      undecided: true,
      options: [
        {
          label: `只念“${excerpt(spoken.map((span) => text.slice(span.start, span.end)).join(''))}”`,
          operations: [
            { type: 'remove_line', lineId: line.id },
            ...spoken.map(({ start, end }) => ({
              type: 'add_line' as const,
              shotId: shot.id,
              paragraph: line.paragraph,
              start,
              end,
              characterId,
            })),
          ],
        },
        dismiss('都要念', key),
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

const isSamePlace = (a: string, b: string) => a.includes(b) || b.includes(a);

/**
 * 完全标准的场次标题（编号、地点、时间、内外景都有），拿来和拆好的场对一遍。别的写法不比对：认错了
 * 反而会引着人改错。两个标准的标题之间，模型还说有别的标题时，也不比对那个标题后面的。
 */
function checkHeadings({ source, content }: CheckInput): BreakdownIssue[] {
  const placed = new Set(shotsOf(content).flatMap((shot) => shot.paragraphs));
  const vague = new Set(
    content.withoutShot.filter(({ why }) => why === 'heading').map((one) => one.paragraph),
  );
  const headings = source.paragraphs.flatMap((text, index): (SceneHeading & Place)[] => {
    const paragraph = index + 1;
    if (placed.has(paragraph)) return [];
    const heading = readStandardHeading(text);
    if (heading) return [{ ...heading, paragraph }];
    return vague.has(paragraph) ? [{ location: '', time: '', setting: null, paragraph }] : [];
  });
  const headingOf = (paragraph: number) =>
    headings.findLast((heading) => heading.paragraph < paragraph);

  return content.scenes.flatMap((scene, index) => {
    const starts = scene.shots.flatMap((shot) => {
      const [number] = shot.paragraphs;
      const heading = number === undefined ? undefined : headingOf(number);
      return heading ? [{ shot, heading }] : [];
    });
    const [first] = starts;
    if (!first || starts.some(({ heading }) => heading.location === '')) return [];
    const changes = starts.filter(
      ({ heading }, at) => at > 0 && heading.paragraph !== starts[at - 1]?.heading.paragraph,
    );
    const where = {
      paragraphs: [first.heading.paragraph, ...changes.map(({ heading }) => heading.paragraph)],
      shotIds: [first.shot.id, ...changes.map(({ shot }) => shot.id)],
    };
    if (changes.length > 0) {
      const key = `scene_spans_headings:${scene.id}:${digest(where.shotIds)}`;
      return issue(
        key,
        'scene_spans_headings',
        `第 ${index + 1} 场包括了原文的几场`,
        `原文在这里有 ${changes.length + 1} 个场次标题：${[first, ...changes].map(({ heading }) => heading.location).join('、')}`,
        {
          ...where,
          undecided: true,
          options: [
            { label: '按标题分开', operations: splitByHeadings(content, scene, first, changes) },
            dismiss('就算一场', key),
          ],
        },
      );
    }
    const { location } = first.heading;
    if (scene.location === '' || isSamePlace(scene.location, location)) return [];
    const key = `location_differs:${scene.id}:${scene.location}`;
    return issue(
      key,
      'location_differs',
      `第 ${index + 1} 场的地点和原文的标题不同`,
      `标题写的是${location}，现在是${scene.location}`,
      {
        ...where,
        undecided: true,
        options: [
          {
            label: `改成${location}`,
            operations: [{ type: 'edit_scene', sceneId: scene.id, changes: { location } }],
          },
          dismiss(`就是${scene.location}`, key),
        ],
      },
    );
  });
}

interface Place {
  paragraph: number;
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
function likelySpeakers(
  source: ScriptSource,
  content: BreakdownContent,
  shot: DraftShot,
  /** 冒号前面正好写着的那个人，放在最前。 */
  named: DraftCharacter | undefined,
) {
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
  const others = content.characters.filter((one) => one !== named && ids.has(one.id));
  return [...(named ? [named] : []), ...others].slice(0, 3);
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
  const alone = standaloneNames(source, content);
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

/** 单独说过话，或者单独写在人物表里的称呼。 */
function standaloneNames(source: ScriptSource, content: BreakdownContent): Set<string> {
  const listed = content.withoutShot
    .filter(({ why }) => why === 'cast')
    .flatMap(({ paragraph }) => source.paragraphs[paragraph - 1]?.match(/[\p{L}\p{N}]+/gu) ?? []);
  return new Set([...speakerLabels(source, content).values(), ...listed]);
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
export function chooseLook(character: Pick<DraftCharacter, 'lookId'>, match: KnownCharacter) {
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
