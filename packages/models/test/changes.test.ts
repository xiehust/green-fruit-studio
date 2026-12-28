import { expect, test } from 'vitest';
import {
  type CharacterSnapshot,
  type ComparedSegment,
  compareSegments,
  type LineSnapshot,
  type Origin,
} from '../src/index.ts';
import { line, person, picture, prepare, segment, shot } from './fixtures.ts';

/** 固定的随机数，每次都一样，失败时能重现。 */
function randomFrom(seed: number) {
  let state = seed;
  return (count: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % count;
  };
}

/** 各处内容各取第几种写法。 */
type Choice = Record<string, number>;
const PEOPLE = ['阿栀', '陆沉', '林晚'];
const LINES = ['一', '二'];
const OPTIONS: Choice = {
  action: 3,
  time: 2,
  place: 3,
  placeText: 2,
  placeImage: 2,
  ...Object.fromEntries(
    PEOPLE.flatMap((name) => [
      [`${name}出场`, 2],
      [`${name}造型`, 2],
      [`${name}描述`, 2],
      [`${name}外貌`, 2],
      [`${name}图`, 2],
    ]),
  ),
  ...Object.fromEntries(
    LINES.flatMap((id) => [
      [`${id}有`, 2],
      [`${id}文字`, 2],
      [`${id}说话人`, 2],
      [`${id}语气`, 2],
      [`${id}画外`, 2],
      [`${id}配音`, 3],
    ]),
  ),
};

/** 按写法拼出一份内容。出场和台词的先后固定，因为换先后有单独的规则。 */
function build(choice: Choice): ComparedSegment {
  const pick = (key: string) => choice[key] ?? 0;
  const cast = PEOPLE.filter((name) => pick(`${name}出场`) === 1);
  const lines = LINES.filter((id) => pick(`${id}有`) === 1).map((id): LineSnapshot => {
    const job = pick(`${id}配音`);
    return {
      ...line(PEOPLE[pick(`${id}说话人`)] ?? '', ['走吧', '别走'][pick(`${id}文字`)] ?? ''),
      id,
      tone: ['', '哽咽'][pick(`${id}语气`)] ?? '',
      offscreen: pick(`${id}画外`) === 1,
      speech: job === 0 ? null : { jobId: `${id}${job}`, mediaId: `${id}${job}` },
    };
  });
  const looks = new Map<string, Origin>();
  const characters = PEOPLE.flatMap((name): CharacterSnapshot[] => {
    if (!cast.includes(name)) {
      return lines.some((one) => one.characterId === name) ? [{ ...person(name), look: null }] : [];
    }
    const { look } = person(name);
    const owner = `${name}${pick(`${name}造型`)}`;
    looks.set(name, { ownerId: owner, number: 1 });
    return look
      ? [
          {
            characterId: name,
            name,
            look: {
              ...look,
              description: `描述${pick(`${name}描述`)}`,
              appearance: `外貌${pick(`${name}外貌`)}`,
              images: look.images.map((one) => ({
                ...one,
                id: `${owner}${one.purpose}${pick(`${name}图`)}`,
              })),
            },
          },
        ]
      : [];
  });
  const place = `地点${pick('place')}`;
  const content = segment({
    time: `时间${pick('time')}`,
    location: {
      approvedId: place,
      // 三个地点同名。
      name: '站台',
      description: `地点描述${pick('placeText')}`,
      images: [picture(`${place}图${pick('placeImage')}`, 'wide')],
    },
    characters,
    shots: [shot(1, { action: `动作${pick('action')}`, cast, lines })],
  });
  return {
    segment: content,
    location: { ownerId: place, number: 1 },
    looks,
    imageIds: new Set(
      prepare(content).request.materials.flatMap((one) =>
        one.kind === 'image' ? [one.mediaId] : [],
      ),
    ),
    voices: new Map(lines.map(({ id }) => [id, '同一个音色'])),
  };
}

/** 实际会发给模型的全部内容。 */
function sentOf({ segment: content }: ComparedSegment): string {
  const { prompt, materials } = prepare(content).request;
  const images = materials.flatMap((one) => (one.kind === 'image' ? [one.mediaId] : []));
  const speech = content.shots.flatMap((one) => one.lines.map((each) => each.speech?.jobId));
  return JSON.stringify([prompt, images, speech]);
}

test('随便怎么改：发给模型的内容变了就一定提示；确认之后，只要再变就一定重新提示', () => {
  const random = randomFrom(20261228);
  const keys = Object.keys(OPTIONS);
  let compared = 0;
  for (let round = 0; round < 60; round += 1) {
    const choice = Object.fromEntries(keys.map((key) => [key, random(OPTIONS[key] ?? 1)]));
    const before = build(choice);
    /** 确认时看到的改动，对应当时会发送的内容。 */
    const accepted = new Map<string, string>();
    for (let step = 0; step < 60; step += 1) {
      const key = keys[random(keys.length)] ?? '';
      choice[key] = random(OPTIONS[key] ?? 1);
      const now = build(choice);
      const changes = compareSegments(before, now);
      const sent = sentOf(now);
      if (sent !== sentOf(before)) expect(changes, sent).not.toEqual([]);
      const seen = JSON.stringify(changes.map((one) => [one.key, one.value]).sort());
      expect(accepted.get(seen) ?? sent).toBe(sent);
      accepted.set(seen, sent);
      compared += 1;
    }
  }
  expect(compared).toBe(3600);
});
