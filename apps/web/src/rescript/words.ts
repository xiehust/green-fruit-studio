import {
  type ChangeEffect,
  type ModeCents,
  type Rescript,
  type RescriptChange,
  type RescriptChoice,
  type RescriptProblem,
  type RescriptShotView,
  type RescriptSummary,
  SHOT_EDIT_LABELS,
  type ShotPlace,
  spentCents,
  type UnaffectedReason,
} from '@green-fruit/shared';
import { describeBoth, formatYuan, SIMULATED_NOTE } from '../money.ts';

/** 每一处是什么。 */
const KIND_LABELS: Record<RescriptChange['kind'], string> = {
  title: '集名',
  scene: '这一场的地点和时间',
  line: '台词',
  line_gone: '台词没有了',
  line_added: '多出来的话',
  action: '动作',
  shot_gone: '剧本里删掉了',
  added: '新加的',
  moved: '换了先后',
  line_order: '台词的先后变了',
};

/** 只加了标题，没有新的镜头要写。 */
export const isOnlyHeading = (change: RescriptChange) =>
  change.kind === 'added' && change.draft.groups.every((group) => group.shots.length === 0);
export function kindLabel(change: RescriptChange): string {
  if (change.kind === 'moved' && change.cause === 'heading') return '换了场';
  return isOnlyHeading(change) ? '新的一场' : KIND_LABELS[change.kind];
}

const FOLLOW: Partial<Record<RescriptChange['kind'], string>> = {
  line_gone: '删掉这一句',
  line_added: '加上这一句',
  shot_gone: '删掉镜头',
  moved: '挪过去',
  line_order: '按新的先后',
};
export function choiceLabel(change: RescriptChange, choice: RescriptChoice): string {
  const { kind } = change;
  if (isOnlyHeading(change)) {
    return { follow: '分成新的一场', keep: '不分', own: '我自己来' }[choice];
  }
  if (kind === 'title' && change.after === '' && choice === 'follow') return '去掉集名';
  if (choice === 'follow') return FOLLOW[kind] ?? '照新的改';
  if (choice === 'own') return kind === 'added' ? '做成新镜头' : '我自己来';
  if (kind === 'added') return change.key.startsWith('unfilmed') ? '仍然不用拍' : '不用拍';
  if (kind === 'line_added') return '不用念';
  if (kind === 'shot_gone') return '保留镜头';
  return '保持原样';
}

const PROBLEMS: Record<RescriptProblem, string> = {
  speaker: '不确定现在是谁说的，要你来选。',
  aside: '中间多了括号或引号外面的字，不确定要不要念，要你来写。',
  colon: '里面可能有另一个人说的话，要你来分。',
  mixed: '这一段里几个人的话分不清，请自己改。',
  doubtful: '改完多了引号、称呼或者整句的话，或者只剩几个字，不能确定对不对。请选“我自己来”核对。',
  long: '一句最多 300 字，要你来分成几句。',
  tone: '括号里的说明也变了，但语气不是照着它写的。要改语气，请选“我自己来”。',
  rewritten: '动作是你改写过的，程序不动它。要不要改，由你来写。',
  paraphrased: '动作不是照抄原文的，程序不知道该改哪几个字，要你来写。',
  heading: '标题的写法认不准，或者你改过，请你核对。',
  partial: '这个镜头里只有一部分挪了地方，不能整个挪过去。需要时，请到镜头里自己改。',
  within: '这一段拆给了几个镜头，段里的先后变了。需要时，请在画布上自己调整先后。',
};

/** 台词原来有人念，所以多半是换了人。 */
export const problemText = (change: RescriptChange, problem: RescriptProblem): string =>
  change.kind === 'line' && problem === 'speaker'
    ? '说话的人可能变了，不确定现在是谁，要你来选。'
    : PROBLEMS[problem];

export const REASONS: Record<UnaffectedReason, string> = {
  already: '镜头已经和它一样',
  no_shot: '原来就没有做成镜头',
  title: '集名，在上面单独问',
  line_removed: '这句台词你已经从镜头里删掉了',
  marks: '只差标点或空白，镜头不用改',
  unspoken: '原来就没有人念的字，镜头不用改',
  inside_shot: '还在同一个镜头里，台词的先后没有变',
  no_heading: '标题没有了，前面也没有别的场，镜头留在原来的场',
  heading_asked: '后面的镜头要进新的一场，在那里一起问',
};

/**
 * 只改了字、照着改就行的台词和动作，可以一次全部接受。主人在镜头里改过的不算；动作要整句照抄、只换掉那
 * 几句，只是删掉的不算。
 */
export const isPlainEdit = (change: RescriptChange) =>
  isPlainLine(change) ||
  (change.kind === 'action' &&
    change.choices.includes('follow') &&
    change.problems.length === 0 &&
    change.edits?.every(({ text }) => text !== '') === true);
const isPlainLine = (change: RescriptChange) =>
  change.kind === 'line' &&
  change.choices.includes('follow') &&
  !change.edited &&
  change.problems.length === 0 &&
  change.before.characterId === change.after.characterId &&
  change.before.tone === change.after.tone &&
  change.before.offscreen === change.after.offscreen;

/** 模拟的和真实的分开写。都没有时为空。 */
export function describeCents({ simulated, real }: ModeCents): string {
  return [
    ...(real > 0 ? [formatYuan(real)] : []),
    ...(simulated > 0 ? [`${formatYuan(simulated)}（${SIMULATED_NOTE}）`] : []),
  ].join('，另有 ');
}

const describeExpiring = ({
  takes,
  candidates,
  selected,
}: Pick<ChangeEffect, 'takes' | 'candidates' | 'selected'>) => {
  const parts = [
    ...(takes > 0 ? [`${takes} 次配音`] : []),
    ...(candidates > 0 ? [`${candidates} 个视频候选`] : []),
  ];
  if (parts.length === 0) return '';
  const chosen = selected > 0 ? `（${selected} 个正在选用）` : '';
  return `${parts.join('、')}会变成可能过期${chosen}`;
};

const describeUnusable = (count: number, selected = 0) =>
  `合成的一段会分开，原来的 ${count} 个候选不能再选用${selected > 0 ? `（${selected} 个正在选用）` : ''}，合回去才能再选`;

/** 重做或者新做一次要多少钱，接在“各重做一次”后面。没有要做的时为空。 */
function describeWork(cents: ModeCents): string {
  const priced = describeCents(cents);
  if (!cents.free) return priced && `约 ${priced}`;
  return priced ? `约 ${priced}，用自己部署的模型的不另外计费` : '不另外计费';
}

/** 照着改这一处会怎样，一句一条。 */
export function describeEffect(effect: ChangeEffect | undefined): string[] {
  if (!effect) return [];
  const redo = describeWork(effect.redo);
  const again = redo && `，各重做一次${redo}`;
  const expiring = describeExpiring(effect);
  const { unusable, active, held, spent } = effect;
  return [
    ...(expiring ? [`${expiring}${again}`] : []),
    ...(unusable > 0
      ? [`${describeUnusable(unusable, expiring ? 0 : effect.selected)}${expiring ? '' : again}`]
      : []),
    ...(active > 0
      ? [
          spent
            ? `还有 ${active} 个正在生成，钱已经占着，删掉之后只在“生成记录”里`
            : `还有 ${active} 个正在生成，做完之后也可能过期`,
        ]
      : []),
    ...(held > 0
      ? [
          spent
            ? `还有 ${held} 个停着，钱已经占着，删掉之后只能去“生成记录”里处理`
            : `还有 ${held} 个停着，接着做完之后也可能过期`,
        ]
      : []),
    ...(effect.spent ? [describeSpent(effect)] : []),
  ];
}
function describeSpent({ spent }: ChangeEffect): string {
  const isFree = !spent || (spentCents(spent.simulated) === 0 && spentCents(spent.real) === 0);
  return isFree
    ? '这个镜头还没有花过钱'
    : `这个镜头已经${describeBoth(spent)}。删掉之后，花过的钱和结果在“生成记录”里`;
}

/** 预览和记录里的几条。 */
export function describeSummary(summary: RescriptSummary): string[] {
  const { expiring, unusable, redo, create, removed } = summary;
  const again = describeWork(redo);
  const expired = describeExpiring(expiring);
  const made = describeWork(create);
  const lost = spentCents(removed.simulated) > 0 || spentCents(removed.real) > 0;
  return [
    expired || '没有配音和候选会过期',
    ...(unusable && unusable.candidates > 0
      ? [describeUnusable(unusable.candidates, unusable.selected)]
      : []),
    ...(again ? [`上面这些各重做一次${again}`] : []),
    ...(expiring.active > 0 ? [`${expiring.active} 个正在生成的，做完之后也可能过期`] : []),
    ...(expiring.held ? [`${expiring.held} 个停着的，接着做完之后也可能过期`] : []),
    ...(made ? [`新镜头各做一次${made}`] : []),
    ...(lost ? [`删掉的镜头已经${describeBoth(removed)}，结果在“生成记录”里`] : []),
    ...(summary.newCharacters.length > 0 ? [`新建角色：${summary.newCharacters.join('、')}`] : []),
    ...(summary.newLocations.length > 0 ? [`新建地点：${summary.newLocations.join('、')}`] : []),
  ];
}

export const describeShotEdits = ({ number, what }: RescriptSummary['shots'][number]) =>
  `镜头 ${number}：${what.map((one) => SHOT_EDIT_LABELS[one]).join('、')}`;

export function countSummary({ followed, written, kept }: RescriptSummary): string {
  return [
    `照新的改 ${followed} 处`,
    ...(written > 0 ? [`自己写或者用模型拆的 ${written} 处`] : []),
    ...(kept > 0 ? [`保持原样 ${kept} 处`] : []),
  ].join('，');
}

const shotOf = ({ shots }: Rescript, id: string) => shots.find((shot) => shot.id === id);
/** 是哪一处。 */
export function titleOf(change: RescriptChange, rescript: Rescript): string {
  const label = kindLabel(change);
  if ('shotId' in change) {
    return `镜头 ${shotOf(rescript, change.shotId)?.number ?? '?'} ${label}`;
  }
  if (change.kind === 'added') return `${label}第 ${change.next.join('、')} 段`;
  if (change.kind === 'moved') return `${label}：${namesOf(change.shotIds, rescript)}`;
  return label;
}
export const namesOf = (ids: readonly string[], rescript: Rescript) =>
  nameShots(rescript.shots.filter((shot) => ids.includes(shot.id)));

const EXCERPT_LENGTH = 40;
/** 这一处写着什么，只写开头。看标题就知道的为空。 */
export function excerptOf(change: RescriptChange, rescript: Rescript): string {
  const words = wordsIn(change, rescript).replace(/\s+/g, ' ').trim();
  return words.length > EXCERPT_LENGTH ? `${words.slice(0, EXCERPT_LENGTH)}……` : words;
}
function wordsIn(change: RescriptChange, rescript: Rescript): string {
  switch (change.kind) {
    case 'title':
      return change.before;
    case 'scene':
      return [change.before.location, change.before.time].filter(Boolean).join(' · ');
    case 'line':
    case 'line_gone':
      return change.before.text;
    case 'line_added':
      return change.after.text;
    case 'action':
      return change.before;
    case 'shot_gone': {
      const shot = shotOf(rescript, change.shotId);
      return [shot?.action, ...(shot?.lines.map((line) => line.text) ?? [])]
        .filter(Boolean)
        .join(' ');
    }
    case 'added':
      return change.next.map((one) => rescript.next.paragraphs[one - 1] ?? '').join(' ');
    default:
      return '';
  }
}

/** 换了说话的人之后，原来那个人还留在镜头里的哪里。程序不替主人去掉。 */
export function describeLeftSpeaker(change: RescriptChange, rescript: Rescript): string | null {
  if (change.kind !== 'line' || change.before.characterId === change.after.characterId) return null;
  const { characterId } = change.before;
  const shot = shotOf(rescript, change.shotId);
  const person = rescript.known.characters.find((one) => one.id === characterId);
  const others = shot?.lines.filter(({ id }) => id !== change.lineId) ?? [];
  if (!shot || !person || others.some((line) => line.characterId === characterId)) return null;
  const inCast = shot.cast.some((one) => one.characterId === characterId);
  const inAction = [person.name, ...person.aliases].some((name) => shot.action.includes(name));
  if (!inCast && !inAction) return null;
  const where = [...(inCast ? ['出场的人'] : []), ...(inAction ? ['动作'] : [])].join('和');
  return `${person.name}还写在${where}里。不再需要时，换好之后请到镜头里去掉`;
}

export const scriptName = ({ name, order }: { name: string; order: number }) =>
  `${name || '粘贴的剧本'} · 第 ${order} 集`;

/** “第 1 场 · 镜头 3 的后面”。 */
export function describePlace({ scenes, shots }: Rescript, place: ShotPlace | null): string {
  if (!place) return '新的一场';
  const scene = scenes.find(({ id }) => id === place.sceneId);
  const shot = shots.find(({ id }) => id === place.after);
  const [short = ''] = scene?.label.split(' · ') ?? [];
  return shot ? `${short} · 镜头 ${shot.number} 的后面` : `${short}的最前`;
}

export const nameShots = (shots: readonly Pick<RescriptShotView, 'number'>[]) =>
  `镜头 ${shots.map(({ number }) => number).join('、')}`;
