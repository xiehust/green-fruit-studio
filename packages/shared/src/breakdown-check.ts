import {
  type BreakdownContent,
  type BreakdownOperation,
  comparePlaces,
  DRAFT_SHOT_MAX_MS,
  DRAFT_SHOT_MIN_MS,
  type DraftCharacter,
  type DraftShot,
  findByName,
  lineText,
  locationsOf,
  namesOf,
  neededMs,
  type SegmentLimits,
  shotsOf,
} from './breakdown.ts';
import {
  findOverlap,
  findSplit,
  nameKey,
  splitLongSpan,
  unplacedSpeech,
} from './breakdown-edit.ts';
import { mentionedNames, needsShot, type ScriptSource, type Span } from './script.ts';
import { ALIASES_MAX } from './settings.ts';
import { seconds } from './shots.ts';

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
  | 'choose_look'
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
    ...checkDurations(input),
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
  for (const number of uncoveredParagraphs(source, content)) {
    const last = groups.at(-1);
    const previous = last?.at(-1);
    if (last && previous !== undefined && isBetween(previous, number)) last.push(number);
    else groups.push([number]);
  }
  return groups.map((paragraphs) => {
    const [first = 1] = paragraphs;
    const words = paragraphs.map((number) => source.paragraphs[number - 1] ?? '');
    const shot = nearestShot(content, first);
    const scene = content.scenes.find((one) => shot && one.shots.includes(shot));
    const hasSpeech = paragraphs.some((number) => source.infos[number - 1]?.kind === 'dialogue');
    const options: IssueOption[] = [];
    if (shot && scene) {
      options.push({
        label: `加进镜头 ${numberOf(content, shot)}`,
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
    options.push({
      label: paragraphs.length > 1 ? '这几段都不要' : '不要这一段',
      operations: [{ type: 'skip_paragraphs', paragraphs, skipped: true }],
    });
    return issue(
      `uncovered:${paragraphs.join(',')}`,
      'uncovered',
      paragraphs.length > 1 ? `有 ${paragraphs.length} 段原文没有镜头` : '有一段原文没有镜头',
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
  const covered = new Set(shotsOf(content).flatMap((shot) => shot.paragraphs));
  const ask = (code: 'missing_line' | 'possible_line', paragraph: number, spans: Span[]) => {
    const text = source.paragraphs[paragraph - 1] ?? '';
    const [first] = spans;
    const last = spans.at(-1);
    if (!first || !last) return;
    const words = spans.map((span) => text.slice(span.start, span.end)).join('');
    const speaker = source.infos[paragraph - 1]?.speaker;
    const shot = nearestShotOf(content, paragraph, first.start);
    const key = `${code}:${paragraph}:${first.start}-${last.end}`;
    const operations = spans
      .flatMap((span) => splitLongSpan(text, span))
      .map((span) => ({
        type: 'add_line' as const,
        shotId: shot?.id ?? '',
        paragraph,
        ...span,
        characterId: null,
      }));
    issues.push(
      issue(
        key,
        code,
        code === 'missing_line' ? '有一句台词没有人念' : '这一句是不是台词？',
        `第 ${paragraph} 段${speaker ? `，${speaker}` : ''}：“${excerpt(words)}”`,
        {
          paragraphs: [paragraph],
          shotIds: shot ? [shot.id] : [],
          options: [
            ...(shot ? [{ label: `加进镜头 ${numberOf(content, shot)}`, operations }] : []),
            dismiss('不是台词', key),
          ],
        },
      ),
    );
  };
  for (const paragraph of [...covered].sort((a, b) => a - b)) {
    ask('missing_line', paragraph, unplacedSpeech(source, content, paragraph));
    for (const span of source.infos[paragraph - 1]?.quotes ?? []) {
      if (!findOverlap(content, { paragraph, ...span })) ask('possible_line', paragraph, [span]);
    }
  }

  const shots = shotsOf(content);
  let latest: { line: (typeof shots)[number]['lines'][number]; shot: DraftShot } | null = null;
  for (const shot of shots) {
    const [line] = shot.lines;
    if (line && latest && comparePlaces(latest.line, line) > 0) {
      const key = `line_order:${line.id}`;
      const previous = latest.shot;
      issues.push(
        issue(
          key,
          'line_order',
          `镜头 ${numberOf(content, shot)} 的台词，先后和原文不同`,
          `“${excerpt(lineText(source, line))}”在原文里，排在镜头 ${numberOf(content, previous)} 的“${excerpt(lineText(source, latest.line))}”前面`,
          {
            paragraphs: [line.paragraph, latest.line.paragraph],
            shotIds: [shot.id, previous.id],
            options: [
              { label: '按原文的先后放回去', operations: [moveBack(content, shot)] },
              dismiss('就按现在的先后', key),
            ],
          },
        ),
      );
    }
    const last = shot.lines.at(-1);
    if (last && (!latest || comparePlaces(latest.line, last) < 0)) latest = { line: last, shot };
  }

  for (const shot of shots) {
    for (const line of shot.lines) {
      const speaker = source.infos[line.paragraph - 1]?.speaker ?? null;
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
                  operations: [
                    {
                      type: 'edit_shot',
                      shotId: shot.id,
                      changes: { cast: [...shot.cast, now.id] },
                    },
                  ],
                },
              ],
            },
          ),
        );
      }
      const written = speaker === null ? undefined : findByName(content, speaker);
      if (speaker === null || written?.id === line.characterId) continue;
      const key = `speaker_differs:${line.id}:${line.characterId}`;
      issues.push(
        issue(
          key,
          'speaker_differs',
          `原文写的是${speaker}说的，现在是${now?.name ?? ''}`,
          `镜头 ${numberOf(content, shot)}：“${words}”`,
          {
            ...where,
            options: [
              ...(written ? [{ ...assign(written), label: `改回${written.name}` }] : []),
              dismiss(`就是${now?.name ?? ''}`, key),
            ],
          },
        ),
      );
    }
  }
  return issues;
}

/** 包含这一段的镜头里，最合适放这句台词的一个。 */
function nearestShotOf(content: BreakdownContent, paragraph: number, start: number) {
  const shots = shotsOf(content).filter((shot) => shot.paragraphs.includes(paragraph));
  const isAfter = (shot: DraftShot) =>
    shot.lines.some((line) => comparePlaces(line, { paragraph, start }) > 0);
  return shots.find(isAfter) ?? shots.at(-1);
}

/** 放回去的位置：最后一个台词在它前面的镜头之后。 */
function moveBack(content: BreakdownContent, shot: DraftShot): BreakdownOperation {
  const [first] = shot.lines;
  const others = content.scenes.flatMap((scene) =>
    scene.shots.map((one, index) => ({ scene, one, index })),
  );
  const isLater = (one: DraftShot) =>
    one !== shot && first && one.lines.some((line) => comparePlaces(line, first) > 0);
  // 第一个排在它后面的镜头的前面。
  const target = others.find(({ one }) => isLater(one));
  const before = target?.scene.shots.slice(0, target.index).filter((one) => one !== shot);
  return {
    type: 'move_shot',
    shotId: shot.id,
    sceneId: target?.scene.id ?? '',
    after: before?.at(-1)?.id ?? null,
  };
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
  const places = new Map<string, number[]>();
  for (const [index, text] of source.paragraphs.entries()) {
    for (const name of mentionedNames(text, all)) {
      places.set(name, [...(places.get(name) ?? []), index + 1]);
    }
  }
  const describe = (name: string) => {
    const paragraphs = places.get(name) ?? [];
    return paragraphs.length === 0
      ? `原文里没有“${name}”`
      : `“${name}”在原文第 ${paragraphs.slice(0, 5).join('、')} 段出现${paragraphs.length > 5 ? `，一共 ${paragraphs.length} 段` : ''}`;
  };

  for (const character of content.characters) {
    const { id, name } = character;
    for (const alias of character.aliases.filter((one) => !one.confirmed)) {
      issues.push(
        issue(
          `alias_unconfirmed:${id}:${alias.name}`,
          'alias_unconfirmed',
          `“${alias.name}”是不是${name}？`,
          `${describe(alias.name)}。不处理的话，记成${name}的别名`,
          {
            names: [alias.name],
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
    if (!places.has(name)) {
      issues.push(
        issue(key, 'name_not_in_script', `原文里没有“${name}”`, '这个称呼可能是模型自己起的', {
          options: [{ label: '改称呼', edit: { kind: 'character', id } }, dismiss('就用这个', key)],
        }),
      );
    }
    issues.push(...checkKnown(character, matchKnown(known, character)));
  }

  for (const [index, one] of content.characters.entries()) {
    for (const other of content.characters.slice(index + 1)) {
      if (!looksSame(one.name, other.name)) continue;
      const [main, extra] =
        [...one.name].length >= [...other.name].length ? [one, other] : [other, one];
      const key = `maybe_same_person:${[one.id, other.id].sort().join(':')}`;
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
  const all = content.characters.flatMap(namesOf);
  return content.characters.flatMap((character) => {
    const last = [...character.name].at(-1) ?? '';
    if ([...character.name].length < 2 || !/\p{Script=Han}/u.test(last)) return [];
    const candidates = [...PREFIXES]
      .map((prefix) => prefix + last)
      .filter((name) => !all.includes(name) && !COMMON_WORDS.has(name));
    return candidates.flatMap((name) => {
      const paragraphs = source.paragraphs.flatMap((text, index) =>
        mentionedNames(text, [...all, name]).has(name) ? [index + 1] : [],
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
            { label: '不是，是另一个人', operations: [{ type: 'add_character', name }] },
            dismiss('不是人名', key),
          ],
        },
      );
    });
  });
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
  const key = `known_character:${id}:${match.id}`;
  issues.push(
    issue(
      key,
      'known_character',
      match.name === name ? `作品里已经有“${name}”` : `“${name}”就是作品里的${match.name}`,
      '同一部作品里不能有两个人共用一个叫法，所以按同一个人处理。如果不是同一个人，请改称呼',
      { options: [dismiss('是同一个人', key), rename] },
    ),
  );
  const looks = match.looks.filter((look) => !look.disabled);
  const chosen = chooseLook(character, match);
  const lookKey = `choose_look:${id}`;
  if (looks.length > 1 && chosen && character.lookId === null) {
    issues.push(
      issue(
        lookKey,
        'choose_look',
        `${match.name}穿哪一套？`,
        `有 ${looks.length} 个造型。不处理的话，用“${chosen.name}”`,
        {
          options: looks.slice(0, 5).map((look) => ({
            label: look.name,
            operations: [{ type: 'choose_look', characterId: id, lookId: look.id }],
          })),
        },
      ),
    );
  }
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
