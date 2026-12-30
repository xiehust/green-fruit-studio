import {
  AUTO_LINE,
  type KnownSettings,
  type RescriptDecision,
  type RescriptEpisode,
  type RescriptPlan,
  type RescriptShot,
  readStandardHeading,
  sceneTimeOf,
} from '@green-fruit/shared';
import type { Random } from './random.ts';

/**
 * 写法最规矩的剧本，和照着它直接做成的一集：一段一个镜头。引号里的，和“某人：”后面的是台词，其余照抄
 * 进动作。换剧本时每一处都照新的改，结果应该和直接照新剧本做的一样。
 */
export const PEOPLE = ['林晚', '陆沉', '阿栀', '老周'];
const PLACES = ['旧站台', '末班车厢', '咖啡馆', '天台', '医院走廊', '地下车库'];
const WHO = ['雨水', '灯光', '黑猫', '站牌', '列车', '窗帘', '月亮', '铁门', '收音机', '风衣'];
const DOES = ['慢慢地落下来', '忽明忽暗地闪着', '停在了门口', '倒在了地上', '消失在黑暗里'];
const SAYS = ['你怎么还在这里', '把钥匙还给我', '车票只剩下一张', '那封信是谁写的', '嗯', '不'];

let count = 0;
const uuid = () => {
  count += 1;
  return `00000000-0000-4000-9000-${String(count).padStart(12, '0')}`;
};
export const PLAIN_KNOWN: KnownSettings = {
  characters: PEOPLE.map((name) => ({
    id: uuid(),
    name,
    aliases: [],
    disabled: false,
    looks: [{ id: uuid(), name: '默认造型', disabled: false }],
  })),
  locations: PLACES.map((name) => ({ id: uuid(), name, disabled: false })),
};
const nameOf = (id: string) => PLAIN_KNOWN.characters.find((one) => one.id === id)?.name ?? id;

export function plainEpisode(all: readonly PlainParagraph[]): {
  episode: RescriptEpisode;
  known: KnownSettings;
} {
  const scenes: RescriptEpisode['scenes'] = [];
  let number = 0;
  for (const [index, paragraph] of all.entries()) {
    const text = plainText(paragraph);
    const heading = readStandardHeading(text);
    if (heading) {
      const { location } = heading;
      const time = sceneTimeOf(heading);
      scenes.push({ id: uuid(), locationId: uuid(), location, time, version: 1, shots: [] });
      continue;
    }
    number += 1;
    const { action, lines } = readPlain(paragraph);
    const own = lines.map((line) => ({ ...line, id: uuid() }));
    const shot: RescriptShot = {
      id: uuid(),
      number,
      segmentId: uuid(),
      version: 1,
      durationMs: 3000,
      size: null,
      cameraMove: null,
      action,
      cameraPosition: '',
      lens: '',
      composition: '',
      eyeline: '',
      focus: '',
      cast: [],
      lines: own.map(({ id, name, start, end }) => ({
        id,
        characterId: PLAIN_KNOWN.characters.find((one) => one.name === name)?.id ?? '',
        text: text.slice(start, end),
        tone: '',
        offscreen: false,
        pauseMs: 300,
        delivery: AUTO_LINE,
      })),
      source: {
        paragraphs: [index + 1],
        lines: own.map(({ id, start, end }) => ({ lineId: id, paragraph: index + 1, start, end })),
        action,
        former: [],
      },
    };
    scenes.at(-1)?.shots.push(shot);
  }
  return { episode: { title: '', version: 1, scenes }, known: PLAIN_KNOWN };
}

/** 一段，或者写成一句一句的，这样没有引号也知道哪些是台词。 */
export type PlainParagraph = string | readonly string[];
export const plainText = (one: PlainParagraph) => (typeof one === 'string' ? one : one.join(''));

const SAID = /^(\S{2})：(“?)([^”]*)”?$/;
function readPlain(paragraph: PlainParagraph) {
  // 一整段的，引号里的都是台词；没有引号时，冒号后面都是。
  const units =
    typeof paragraph !== 'string'
      ? paragraph
      : paragraph.includes('“')
        ? paragraph.split(/(\S{2}：“[^”]*”)/)
        : [paragraph];
  let at = 0;
  let action = '';
  const lines: { name: string; start: number; end: number }[] = [];
  for (const unit of units) {
    const said = SAID.exec(unit);
    if (said) {
      const start = at + 3 + (said[2]?.length ?? 0);
      lines.push({ name: said[1] ?? '', start, end: start + (said[3]?.length ?? 0) });
    } else action += unit;
    at += unit.length;
  }
  return { action, lines };
}

/** 只看剧情：每场的地点和时间，每个镜头的动作和台词。空的场不算。标点不同不算。 */
export const storyOf = ({ scenes }: RescriptEpisode) =>
  scenes
    .filter((scene) => scene.shots.length > 0)
    .map(({ location, time, shots }) => [
      `${location} ${time}`,
      ...shots.map(({ action, lines }) => [
        action.replace(/[^\p{L}\p{N}]/gu, ''),
        ...lines.map((line) => `${nameOf(line.characterId)}：${line.text}`),
      ]),
    ]);

/** 能照新的改的都照着改，新镜头用程序摆好的，其余的保持原样。 */
export const followAll = ({ changes }: RescriptPlan): RescriptDecision[] =>
  changes.map((change) => {
    if (change.choices.includes('follow')) return { key: change.key, choice: 'follow' };
    if (change.kind !== 'added') return { key: change.key, choice: 'keep' };
    return { key: change.key, choice: 'own', own: { shots: change.draft } };
  });

let scene = 0;
export const plainHeading = ({ pick, int }: Random) => {
  scene = (scene % 90) + 1;
  return `${1 + int(9)}-${scene} ${pick(PLACES)} ${pick(['夜', '日', '黄昏'])} ${pick(['内', '外'])}`;
};
const sentence = ({ pick }: Random) => `${pick(WHO)}${pick(DOES)}。`;
const speech = ({ pick }: Random) => `${pick(SAYS)}，${pick(SAYS)}${pick(['。', '？', '！'])}`;
/** 同一段里可以有叙述和几个人的话。 */
export function plainParagraph(random: Random): string {
  const { pick, int, chance } = random;
  if (chance(0.4)) return `${pick(PEOPLE)}：${speech(random)}`;
  if (chance(0.4)) return sentence(random) + sentence(random);
  return mixedUnits(random, 2 + int(3)).join('');
}
export const mixedUnits = (random: Random, length: number, quoted = 1): string[] =>
  Array.from({ length }, () => {
    if (!random.chance(0.6)) return sentence(random);
    const [who, words] = [random.pick(PEOPLE), speech(random)];
    return random.chance(quoted) ? `${who}：“${words}”` : `${who}：${words}`;
  });
export function plainScript(random: Random): string[] {
  return Array.from({ length: 1 + random.int(3) }, () => [
    plainHeading(random),
    ...Array.from({ length: 1 + random.int(5) }, () => plainParagraph(random)),
  ]).flat();
}
