import type { StandingSource } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { standingSourceOf, VIDEO_MODELS, type VideoModel, videoModelId } from '../src/index.ts';
import { line, person, segment, shot } from './fixtures.ts';

/*
 * 页面上写着站位靠什么告诉模型，写错了主人会白拍一条。每个模型、每种情况都和真的拼出来的提示词对一遍。
 */

const SPOT = '阿栀在最左边，朝右。';
const cast = ['阿栀'];
const english = { text: '阿栀 stands on the far left, facing right.', sound: 'rain' };
const spoken = line('阿栀', '你来了。', { speech: null });
const dubbed = line('阿栀', '你来了。');
const voice = { characterId: '阿栀', referenceId: 'reference', mediaId: 'voice' };
const own = (changes: Parameters<typeof segment>[0] = {}) =>
  segment({
    ...{ characters: [person('阿栀')], blocking: SPOT, shots: [shot(1, { cast })] },
    ...changes,
  });
const previz = {
  ...{ id: '白模', number: 1, trackId: '每一帧', beats: [] },
  shots: [{ id: '镜头1', startMs: 0, endMs: 5000 }],
  people: [{ name: '阿栀', color: 'orange', characterId: '阿栀' }],
};
const CASES = {
  什么都没写: own({ blocking: '' }),
  写了站位: own(),
  有台词: own({ shots: [shot(1, { cast, lines: [dubbed] })] }),
  写齐了英文: own({ shots: [shot(1, { cast, english })] }),
  照标准音说: own({ shots: [shot(1, { cast, english, lines: [spoken] })], voice }),
  配音加英文: own({ shots: [shot(1, { cast, english, lines: [dubbed] })] }),
  // “开场站位”空着、英文写好了：先写英文、后摆舞台的就是这样。
  只有英文: own({ blocking: '', shots: [shot(1, { cast, english })] }),
  只有英文照标准音: own({
    ...{ blocking: '', voice, shots: [shot(1, { cast, english, lines: [spoken] })] },
  }),
  只有英文加配音: own({ blocking: '', shots: [shot(1, { cast, english, lines: [dubbed] })] }),
  英文对不上了: own({
    ...{ blocking: '', shots: [shot(1, { cast, english: { ...english, stale: ['动作'] } })] },
  }),
  第二个镜头才有英文: own({ blocking: '', shots: [shot(1, { cast }), shot(2, { cast, english })] }),
  有白模: own({ previz }),
};
const ENGLISH = expect.toBeOneOf([
  'textAndEnglish',
  'english',
  'englishOnly',
] satisfies StandingSource[]);
const sourcesOf = (model: VideoModel) =>
  Object.fromEntries(
    Object.entries(CASES).map(([name, content]) => [name, standingSourceOf(model, content)]),
  );

test.each(VIDEO_MODELS.map((model) => [videoModelId(model), model] as const))(
  '%s：说的和真的会发的一样',
  (_, model) => {
    for (const [name, content] of Object.entries(CASES)) {
      const { request, inEnglish } = model.prepare(content);
      const { prompt, materials } = request;
      const source = standingSourceOf(model, content);
      // 名字换成了编号，后面那半句原样在里面。
      expect([name, prompt.includes('在最左边，朝右')]).toEqual([
        ...[name, source === 'text' || source === 'textAndEnglish'],
      ]);
      // 英文里写了站位的，不能说没有告诉模型。
      const hasEnglish = prompt.includes('on the far left, facing right');
      expect([name, hasEnglish]).toEqual([name, inEnglish.length > 0]);
      if (inEnglish.includes('镜头1')) expect([name, source]).toEqual([name, ENGLISH]);
      if (source === 'empty') expect([name, inEnglish.includes('镜头1')]).toEqual([name, false]);
      const hasPreviz = materials.some(({ kind }) => kind === 'video');
      expect([name, hasPreviz]).toEqual([name, source === 'previz']);
    }
  },
);

test('看英文的写齐了英文就不发中文的那一句；照不了白模的有白模也照样发', () => {
  const modelOf = (id: string) =>
    VIDEO_MODELS.find((model) => videoModelId(model) === id) as VideoModel;
  const expected = (changes: Partial<Record<keyof typeof CASES, StandingSource>>) => ({
    ...{ 什么都没写: 'empty', 写了站位: 'text', 有台词: 'text', 写齐了英文: 'text' },
    ...{ 照标准音说: 'text', 配音加英文: 'text', 有白模: 'text' },
    ...{ 只有英文: 'empty', 只有英文照标准音: 'empty', 只有英文加配音: 'empty' },
    ...{ 英文对不上了: 'empty', 第二个镜头才有英文: 'empty' },
    ...changes,
  });
  for (const id of ['self-hosted-h3', 'self-hosted-fasth3']) {
    expect(sourcesOf(modelOf(id)), id).toEqual(
      expected({
        ...{ 写齐了英文: 'english', 照标准音说: 'english', 配音加英文: 'textAndEnglish' },
        ...{ 只有英文: 'englishOnly', 只有英文照标准音: 'englishOnly' },
        ...{ 只有英文加配音: 'englishOnly', 有白模: 'previz' },
      }),
    );
  }
  expect(sourcesOf(modelOf('magi-2'))).toEqual(expected({ 有白模: 'previz' }));
  expect(sourcesOf(modelOf('self-hosted-magi-2'))).toEqual(expected({}));
});

test('从开场图开始拍的照那张图', () => {
  const opening = { jobId: 'job', number: 2, mediaId: 'opening', plate: null, people: cast };
  const model = VIDEO_MODELS.find(({ opensFrom }) => opensFrom) as VideoModel;
  const content = own({ opening, shots: [shot(1, { cast, english })] });
  expect(standingSourceOf(model, content)).toBe('opening');
  expect(model.prepare(content).request.prompt).not.toContain('最左边');
});
