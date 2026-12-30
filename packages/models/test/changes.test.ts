import { expect, test } from 'vitest';
import {
  type CharacterSnapshot,
  type ComparedSegment,
  changesSince,
  compareSegments,
  type DetectedChange,
  type LineSnapshot,
  type LineSpeechState,
  type Origin,
  type PrevizSnapshot,
  withoutSettled,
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
const LINES = ['一', '二', '三'];
const ORDERS = ['一二三', '三一二', '二三一', '三二一'];
const TEXTS = ['走吧', '别走'];
const VOICES = ['女声', '男声'];
const OPTIONS: Choice = {
  action: 3,
  time: 2,
  place: 3,
  placeText: 2,
  placeImage: 2,
  /** 出场的先后反过来。不算改动，但图太多时，会影响带哪几张。 */
  reversed: 2,
  /** 没有白模、第几版。第 1、2 版写的按秒动作一样。 */
  previz: 4,
  /** 台词按哪种先后。 */
  order: ORDERS.length,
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
      // 现在用哪一次配音：每一次都是照某种文字和音色配的。
      [`${id}配音`, 4],
      [`${id}音色`, 2],
    ]),
  ),
};
const takeOf = (id: string, index: number) => ({
  jobId: `${id}${index}`,
  text: TEXTS[index % 2],
  voice: VOICES[index >> 1] ?? '',
  // 每一次的时长都不同，这样看说明就分得出是哪一次。
  durationMs: 1000 + LINES.indexOf(id) * 1000 + index * 100,
});
/** 确认过“继续用”的配音：哪一次，对着什么文字和音色确认的。 */
type Confirmed = ReadonlySet<string>;
const confirmationOf = (choice: Choice, id: string) =>
  [id, choice[`${id}配音`], choice[`${id}文字`], choice[`${id}音色`]].join();

const previzOf = (number: number): PrevizSnapshot => ({
  id: `白模${number}`,
  number,
  trackId: `每一帧${number}`,
  shots: [{ id: '镜头1', startMs: 0, endMs: 5000 }],
  people: [],
  beats: [{ startMs: 0, endMs: 2000, text: number > 2 ? '转身' : '起身' }],
});

/** 按写法拼出一份内容。 */
function build(choice: Choice, confirmed: Confirmed): ComparedSegment {
  const pick = (key: string) => choice[key] ?? 0;
  const cast = PEOPLE.filter((name) => pick(`${name}出场`) === 1);
  if (pick('reversed')) cast.reverse();
  const speech = new Map<string, LineSpeechState>();
  const lines = [...(ORDERS[pick('order')] ?? '')]
    .filter((id) => pick(`${id}有`) === 1)
    .map((id): LineSnapshot => {
      const text = TEXTS[pick(`${id}文字`)] ?? '';
      const voice = VOICES[pick(`${id}音色`)] ?? '';
      const take = takeOf(id, pick(`${id}配音`));
      const usable =
        (take.text === text && take.voice === voice) || confirmed.has(confirmationOf(choice, id));
      speech.set(id, {
        voice,
        take: { jobId: take.jobId, voice: take.voice, durationMs: take.durationMs, usable },
      });
      return {
        ...line(PEOPLE[pick(`${id}说话人`)] ?? '', text),
        id,
        tone: ['', '哽咽'][pick(`${id}语气`)] ?? '',
        offscreen: pick(`${id}画外`) === 1,
        ...(pick(`${id}停顿`) === 1 ? { pauseMs: 2000 } : {}),
        speech: usable ? { jobId: take.jobId, mediaId: take.jobId } : null,
      };
    });
  const looks = new Map<string, Origin>();
  const order = pick('reversed') ? [...PEOPLE].reverse() : PEOPLE;
  const characters = order.flatMap((name): CharacterSnapshot[] => {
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
    ...(pick('previz') > 0 ? { previz: previzOf(pick('previz')) } : {}),
  });
  return {
    segment: content,
    location: { ownerId: place, number: 1 },
    looks,
    readsEnglish: false,
    imageIds: new Set(
      prepare(content).request.materials.flatMap((one) =>
        one.kind === 'image' ? [one.mediaId] : [],
      ),
    ),
    followsPreviz: false,
    speech,
  };
}

/** 候选生成时，每句都有能用的配音，音色就是那一次的。 */
function generatedFrom(choice: Choice): ComparedSegment {
  const all = new Set(LINES.map((id) => confirmationOf(choice, id)));
  const built = build(choice, all);
  return {
    ...built,
    speech: new Map(
      [...built.speech].map(([id, state]) => [
        id,
        { ...state, voice: state.take?.voice ?? state.voice },
      ]),
    ),
  };
}

/** 会发给模型的文字。配音有没有确认、出场先后，都不应当影响它，所以先统一。 */
function promptOf(choice: Choice): string {
  const all = new Set(LINES.map((id) => confirmationOf(choice, id)));
  return prepare(build({ ...choice, reversed: 0 }, all).segment).request.prompt;
}
const linesOf = ({ segment }: ComparedSegment) =>
  segment.shots.flatMap(({ lines }) => lines.map(({ id }) => id)).join();
const takesOf = ({ speech }: ComparedSegment) =>
  JSON.stringify([...speech].map(([id, { take }]) => [id, take?.jobId]).sort());
/** 每个造型和地点：定稿的图没变，或者实际发送的没变，都算图没变。 */
function sameImages(one: ComparedSegment, other: ComparedSegment): boolean {
  const imagesOf = ({ segment: { location, characters }, imageIds }: ComparedSegment) =>
    new Map(
      [{ characterId: '地点', look: location }, ...characters].map(({ characterId, look }) => {
        const approved = (look?.images ?? []).map(({ id }) => id).sort();
        return [characterId, { approved, sent: approved.filter((id) => imageIds.has(id)) }];
      }),
    );
  const [first, second] = [imagesOf(one), imagesOf(other)];
  return [...first].every(([id, images]) => {
    const others = second.get(id);
    return (
      others !== undefined &&
      (images.approved.join() === others.approved.join() ||
        images.sent.join() === others.sent.join())
    );
  });
}

const keyOf = (changes: readonly DetectedChange[]) =>
  JSON.stringify(changes.map((one) => [one.key, one.value]).sort());
const withoutOrder = (choice: Choice) => JSON.stringify({ ...choice, reversed: 0 });

interface Accepted {
  choice: Choice;
  changes: DetectedChange[];
  at: ComparedSegment;
  prompt: string;
}
/** 要比几十万次，所以失败时才拼说明。 */
function check(ok: boolean, problem: string, where: () => string) {
  if (!ok) expect.fail(`${problem}：${where()}`);
}

test('随便怎么改、按什么顺序确认：内容变了一定提示，只确认配音或换出场先后一定不提示', () => {
  const random = randomFrom(20261228);
  const keys = Object.keys(OPTIONS);
  const seen = { stillAccepted: 0, onlyConfirmed: 0, promptedAgain: 0 };
  for (let round = 0; round < 80; round += 1) {
    const original = Object.fromEntries(keys.map((key) => [key, random(OPTIONS[key] ?? 1)]));
    const before = generatedFrom(original);
    const choice = { ...original };
    const confirmed = new Set(LINES.map((id) => confirmationOf(choice, id)));
    const acceptances: Accepted[] = [];
    const originalPrompt = promptOf(original);
    for (let step = 0; step < 60; step += 1) {
      if (random(4) === 0) {
        const id = LINES[random(LINES.length)] ?? '';
        confirmed.add(confirmationOf(choice, id));
      } else {
        const key = keys[random(keys.length)] ?? '';
        choice[key] = random(OPTIONS[key] ?? 1);
      }
      const now = build(choice, confirmed);
      const changes = compareSegments(before, now);
      const usable = [...now.speech.values()].every(({ take }) => take?.usable);
      const prompt = promptOf(choice);
      const isSame =
        prompt === originalPrompt && takesOf(now) === takesOf(before) && sameImages(before, now);
      // 和生成时比。配音都能用时，有没有提示和内容有没有变完全一致。
      const where = () => JSON.stringify([original, choice]);
      check(isSame || changes.length > 0, '内容变了却没有提示', where);
      // 配音过期、还没有确认时，也要提示：重新生成时声音还没有定。
      check(usable || changes.length > 0, '配音没有确认却没有提示', where);
      // 两句的字和人都一样时，换了先后，提示词一个字不变；配音是两次不同的，照样要提示。
      const isInOrder = linesOf(now) === linesOf(before);
      check(!(isSame && usable && isInOrder) || changes.length === 0, '没有变却提示了', where);

      for (const accepted of acceptances) {
        const settled = withoutSettled(accepted.changes, changes, before, now);
        const matches = keyOf(settled) === keyOf(changes);
        const whereAccepted = () => JSON.stringify([original, accepted.choice, choice]);
        // 说明里写的，确认时和现在一定不一样，不能写着“新外套 → 新外套”。
        for (const change of changesSince(settled, changes)) {
          // 两句同时互换说话人和先后，拼出来的文字可能恰好一样。
          if (change.what.includes('先后')) continue;
          const images = [change.beforeImages, change.afterImages].map((ids) => ids?.join());
          const isDifferent = change.after !== change.before || images[1] !== images[0];
          check(isDifferent, `说明的前后一样：${change.what}`, whereAccepted);
        }
        // 换先后之后，第一次发送了重新定稿时换上的图，这张图还没有人看过，要提示。
        const isNewlySent = changes.some(
          ({ key }) => key.endsWith('.images') && !accepted.changes.some((one) => one.key === key),
        );
        if (withoutOrder(accepted.choice) === withoutOrder(choice) && !isNewlySent) {
          check(matches || changes.length === 0, '没有变却重新提示了', whereAccepted);
          seen.onlyConfirmed += 1;
        }
        if (matches) {
          const isStillSame =
            prompt === accepted.prompt &&
            takesOf(now) === takesOf(accepted.at) &&
            sameImages(accepted.at, now);
          check(isStillSame, '确认之后又变了，却没有重新提示', whereAccepted);
          seen.stillAccepted += 1;
        } else {
          seen.promptedAgain += 1;
        }
      }
      if (changes.length > 0 && random(3) === 0) {
        acceptances.push({ choice: { ...choice }, changes, at: now, prompt });
      }
    }
  }
  // 三种情况都真的出现过很多次。
  expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(300);
}, 60_000);

test('英文的拍摄说明：看它的模型，加上、改了、去掉都算改过；不看的不算；中文改了只说中文', () => {
  const place = { ownerId: '站台', number: 1 };
  const compared = (english: object | null, readsEnglish = true, action = '起风') => ({
    segment: segment({ shots: [shot(1, { action, ...(english ? { english } : {}) } as never)] }),
    ...{ location: place, looks: new Map(), imageIds: new Set<string>(), speech: new Map() },
    ...{ readsEnglish, followsPreviz: false },
  });
  const [one, two] = [
    { text: 'Wind rises.', sound: 'wind' },
    { text: 'Wind rises.', sound: 'thunder' },
  ];
  const whatOf = (...sides: [ComparedSegment, ComparedSegment]) =>
    compareSegments(...sides).map(({ what }) => what);
  expect(whatOf(compared(null), compared(one))).toEqual(['加上了英文的拍摄说明']);
  expect(whatOf(compared(one), compared(two))).toEqual(['英文的拍摄说明改了']);
  expect(whatOf(compared(one), compared(null))).toEqual(['去掉了英文的拍摄说明']);
  expect(whatOf(compared(one), compared(one))).toEqual([]);
  expect(whatOf(compared(one, false), compared(two, false))).toEqual([]);
  const stale = compared({ ...one, stale: ['动作'] }, true, '下雨');
  expect(whatOf(compared(one), stale)).toEqual(['动作改了']);
});
