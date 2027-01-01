import { FIRST_FRAME_MODEL } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import {
  type FilmedOpening,
  findVideoModel,
  isEnglish,
  type SegmentSnapshot,
  VIDEO_MODELS,
  type VideoModel,
  videoModelId,
} from '../src/index.ts';
import { line, person, segment, shot } from './fixtures.ts';

/** 从选好的开场图开始拍（锁第一帧），见 ADR 0035。 */
const H3 = findVideoModel(FIRST_FRAME_MODEL) as VideoModel;
const [A, B] = [person('阿栀'), person('陆沉')];
const opening = (own: Partial<FilmedOpening> = {}): FilmedOpening => ({
  ...{ jobId: 'job', number: 2, mediaId: 'opening', plate: 'plate' },
  people: [B.characterId, A.characterId],
  ...own,
});
const english = {
  text: '阿栀 turns her head. Only the red lamp on the left goes out',
  sound: 'rain on the roof',
};
const silent = (own: Partial<SegmentSnapshot> = {}) =>
  segment({
    characters: [A, B],
    shots: [shot(7, { durationMs: 2500, size: 'wide', cast: ['阿栀', '陆沉'], english })],
    opening: opening(),
    ...own,
  });
const spoken = (own: Partial<SegmentSnapshot> = {}) =>
  silent({
    voice: { characterId: A.characterId, referenceId: 'reference', mediaId: 'voice' },
    shots: [
      shot(7, {
        ...{ durationMs: 5000, size: 'close', cast: ['阿栀', '陆沉'], english },
        lines: [{ ...line('阿栀', '等等我。', { tone: 'low, restrained' }), speech: null }],
      }),
    ],
    ...own,
  });

test('能从开场图开始拍的只有自部署的原版 H3，别的都写着为什么不能', () => {
  const able = VIDEO_MODELS.filter(({ opensFrom }) => opensFrom);
  expect(able.map(videoModelId)).toEqual([FIRST_FRAME_MODEL]);
  for (const model of VIDEO_MODELS) {
    if (!model.opensFrom) expect(model.whyNoOpenings, model.label).toBeTruthy();
  }
});

const imagesOf = (snapshot: SegmentSnapshot) =>
  H3.prepare(snapshot).request.materials.flatMap((one) => (one.kind === 'image' ? [one] : []));

test('只带开场图和空景，定稿的角色图和地点图都不带；台词以外一个中文都没有；不变的都写出来', () => {
  const { request, problems, notes } = H3.prepare(silent());
  expect([problems, notes]).toEqual([[], []]);
  expect(request.materials).toEqual([
    { kind: 'image', mediaId: 'opening', label: '开场图第 2 张，视频从它开始', opening: true },
    { kind: 'image', mediaId: 'plate', label: '同一处的空景' },
  ]);
  const { prompt } = request;
  expect(isEnglish(prompt)).toBe(true);
  expect(prompt).toContain(
    'the exact first frame of the video; <Picture 2> shows the same place empty.',
  );
  expect(prompt).toContain('[Shot 1] The video starts exactly from <Picture 1>.');
  // 谁是谁靠图里从左到右的先后，不靠出场的先后。
  expect(prompt).toContain('<Subject 2> is the person on the left in <Picture 1>.');
  expect(prompt).toContain('<Subject 3> turns her head. Only the red lamp on the left goes out.');
  expect(prompt).toContain('every lamp, the weather, every object');
  expect(prompt).toContain('Exactly 2 people are in the picture and nobody else ever appears.');
  expect(prompt).toContain('Nobody speaks.');
  expect(prompt).not.toContain('The whole face');
});

test('开场图用的是这一场自己的空景时，写明光线和天气照第一帧；用地点定稿图的不多写', () => {
  const { prompt } = H3.prepare(silent()).request;
  const own = H3.prepare(silent({ opening: opening({ hasOwnPlate: true }) }));
  expect([own.problems, isEnglish(own.request.prompt)]).toEqual([[], true]);
  const added = own.request.prompt.split('\n').filter((line) => !prompt.includes(line));
  expect(added).toHaveLength(1);
  expect(added[0]).toContain('the weather and the colours are those of <Picture 1>');
  expect(added[0]).toContain('unless the action itself changes it');
});

test('不带空景的，提示词里也不提；近的写明整张脸一直在画面里', () => {
  const close = spoken({ opening: opening({ plate: null }) });
  const { prompt } = H3.prepare(close).request;
  expect(imagesOf(close).map(({ mediaId }) => mediaId)).toEqual(['opening']);
  expect(prompt).not.toContain('<Picture 2>');
  expect(prompt).toContain('The whole face always stays completely inside the frame.');
});

test('有台词的带着标准音一起拍，别的声音不带', () => {
  const { request, problems } = H3.prepare(spoken());
  expect(problems).toEqual([]);
  expect(request.materials.at(-1)).toEqual({
    ...{ kind: 'audio', label: '阿栀 的标准音，只照它的音色说', voice: true },
  });
  expect(request.prompt).toContain(
    '<Subject 3> (S1) says (delivery: low, restrained), using the voice timbre of <Audio 1>, <d>[Chinese] 等等我。</d>',
  );
  expect(isEnglish(request.prompt.replace(/<d>.*?<\/d>/g, ''))).toBe(true);
});

test('短的照 4 秒拍，不是整秒的往上取；超过 6 秒的先说明', () => {
  const lasting = (durationMs: number) =>
    H3.prepare(silent({ shots: [shot(7, { durationMs, cast: ['阿栀', '陆沉'], english })] }));
  for (const [durationMs, seconds] of [
    [1500, 4],
    [4000, 4],
    [4200, 5],
    [6000, 6],
  ] as const) {
    const { request, problems } = lasting(durationMs);
    expect([durationMs, request.durationSeconds, problems]).toEqual([durationMs, seconds, []]);
    expect(request.prompt).toContain(`runs for exactly ${seconds} seconds`);
  }
  expect(lasting(6500).problems).toEqual([
    '自部署 H3 从开场图开始拍，最长只试到 6 秒，这个镜头是 6.5 秒。请改短，或者拆成几个镜头，或者改成照老办法拍',
  ]);
});

test('英文没有写齐就只说还差什么，不悄悄换成中文的', () => {
  const plain = silent({ shots: [shot(7, { cast: ['阿栀', '陆沉'] })] });
  expect(H3.prepare(plain).problems).toEqual(['镜头 7 还没有英文的拍摄说明']);
  const stale = silent({
    shots: [shot(7, { cast: ['阿栀', '陆沉'], english: { ...english, stale: ['画面'] } })],
  });
  expect(H3.prepare(stale).problems.join()).toContain('画面改过');
});

test('写了出场、开场图里没有的人，提醒模型不知道是谁；图里有、出场里没有的也编号', () => {
  const lacking = silent({ opening: opening({ people: [A.characterId] }) });
  const { request, notes } = H3.prepare(lacking);
  expect(notes.join()).toContain('开场图里没有陆沉');
  expect(request.prompt).toContain('<Subject 3> is not in <Picture 1> and only enters later.');
  expect(request.prompt).toContain('Nobody other than <Subject 2>, <Subject 3> ever appears.');
  const extra = silent({
    shots: [shot(7, { cast: ['阿栀'], english })],
    opening: opening(),
  });
  expect(H3.prepare(extra).request.prompt).toContain('Exactly 2 people are in the picture');
  // 出场里没有写的那个人也看得到，别人说话时同样要闭着嘴。
  const [talking] = spoken().shots;
  if (!talking) throw new Error('要有镜头');
  const heard = H3.prepare(spoken({ shots: [{ ...talking, cast: [A.characterId] }] }));
  expect(heard.request.prompt).toContain('The others listen with their mouths closed.');
  const alone = H3.prepare(
    spoken({
      shots: [{ ...talking, cast: [A.characterId] }],
      opening: opening({ people: [A.characterId] }),
    }),
  );
  expect(alone.request.prompt).not.toContain('The others listen');
});

test('没有选开场图的照原来的办法，带着定稿的图', () => {
  const { opening: _, ...plain } = spoken();
  const { request } = H3.prepare(plain);
  expect(request.prompt).toContain('<Subject 1> is one person shown in <Picture 1>');
  expect(request.materials.some((one) => one.kind === 'image' && one.opening)).toBe(false);
});

test('开场图里比舞台上多画了人：拍的时候也照图里的人数，不会写成只有一个人', () => {
  const write = (own: Partial<FilmedOpening>) =>
    H3.prepare(
      silent({
        characters: [A],
        shots: [shot(7, { durationMs: 2500, size: 'wide', cast: ['阿栀'], english })],
        opening: opening({ people: [A.characterId], ...own }),
      }),
    ).request.prompt;
  expect(write({})).toContain('Exactly one person is in the picture');
  const three = write({ peopleCount: 3 });
  expect(isEnglish(three)).toBe(true);
  expect(three).toContain('<Subject 2> is one of the 3 people in <Picture 1>.');
  expect(three).toContain('2 more people are in <Picture 1>; they stay in the picture');
  expect(three).toContain('Exactly 3 people are in the picture and nobody else ever appears.');
  expect(three).not.toMatch(/only person|one person is/);
});
