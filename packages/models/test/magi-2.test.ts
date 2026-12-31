import { expect, test } from 'vitest';
import {
  findVideoModel,
  modeOf,
  type SegmentSnapshot,
  VIDEO_MODELS,
  type VideoModel,
  videoModelId,
} from '../src/index.ts';
import { MAGI_2_PROMPT } from '../src/magi-2.ts';
import { checkPrompt } from '../src/segment-video.ts';
import { line, person, picture, segment, shot } from './fixtures.ts';

const MAGI = findVideoModel('magi-2') as VideoModel;
const MAGI_2_5 = findVideoModel('magi-2-5') as VideoModel;
const prepare = (snapshot: SegmentSnapshot) => MAGI.prepare(snapshot);

const dialogue = segment({
  time: '雨夜',
  blocking: '阿栀在左，陆沉在右',
  characters: [person('阿栀'), person('陆沉')],
  shots: [
    shot(7, {
      durationMs: 4000,
      size: 'medium_close',
      cameraMove: 'push_in',
      action: '阿栀看着陆沉',
      cast: ['阿栀', '陆沉'],
      lines: [line('阿栀', '陆沉，你说过会等我的！', { tone: '克制' })],
    }),
    shot(8, {
      durationMs: 4000,
      cast: ['陆沉'],
      lines: [line('陆沉', '我等了，整整三年……', { offscreen: true })],
    }),
  ],
});

test('每个模型的编号都不同，模拟的和真实的分开', () => {
  const ids = VIDEO_MODELS.map(videoModelId);
  expect(ids).toEqual([
    ...['simulated:MiniMax-H3', 'simulated:magi-2', 'magi-2', 'magi-2-5'],
    ...['self-hosted-magi-2', 'self-hosted-fasth3', 'self-hosted-h3'],
  ]);
  expect(MAGI).toMatchObject({ simulated: false, protocol: 'sand_ai', upscale: null });
  for (const model of VIDEO_MODELS) expect(model.simulated).toBe(model.protocol === null);
});

test.each([
  [4, 120, 200],
  [5, 150, 250],
  [30, 900, 1500],
])('%d 秒：批量 %d 分，实时 %d 分，参考图不收费；默认是批量', (seconds, batch, realtime) => {
  const usage = { seconds, images: 10 };
  expect(modeOf(MAGI, null).mode).toBe('batch');
  expect(modeOf(MAGI, 'batch').cents(usage)).toBe(batch);
  expect(modeOf(MAGI, 'realtime').cents(usage)).toBe(realtime);
});

test.each([
  [5, 0, 150, 250],
  [5, 5, 240, 400],
  // 供应商给的秒数带小数时，不足一分按一分算，正好整数的不多算。
  [5, 5.004, 241, 401],
  [5, 1.1, 170, 283],
])(
  'MAGI-2.5 出 %d 秒、参考视频 %d 秒：批量 %d 分，实时 %d 分，参考图不收费',
  (seconds, videoSeconds, batch, realtime) => {
    const usage = { seconds, images: 50, videoSeconds };
    expect(modeOf(MAGI_2_5, null).mode).toBe('batch');
    expect(modeOf(MAGI_2_5, 'batch').cents(usage)).toBe(batch);
    expect(modeOf(MAGI_2_5, 'realtime').cents(usage)).toBe(realtime);
    // MAGI-2 的参考视频仍然免费。
    expect(modeOf(MAGI, 'realtime').cents(usage)).toBe(250);
  },
);

test('MAGI-2.5 的提示词和 MAGI-2 一个字不差；最多 50 张图，提示词最多 20,000 个字符', () => {
  expect(MAGI_2_5).toMatchObject({ simulated: false, protocol: 'sand_ai', free: false });
  expect(MAGI_2_5.prepare(dialogue)).toEqual(prepare(dialogue));

  const { location } = segment();
  const others = Array.from({ length: 60 }, (_, index) => picture(`角度${index}`, 'other'));
  const crowded = segment({ location: { ...location, images: [...location.images, ...others] } });
  const { request, problems } = MAGI_2_5.prepare(crowded);
  expect(problems).toEqual([]);
  expect(request.materials.filter(({ kind }) => kind === 'image')).toHaveLength(50);

  const wordy = (length: number) => segment({ shots: [shot(1, { action: '风'.repeat(length) })] });
  expect(prepare(wordy(16_000)).problems.join()).toContain('MAGI-2 最多 15000 个');
  expect(MAGI_2_5.prepare(wordy(16_000)).problems).toEqual([]);
  expect(MAGI_2_5.prepare(wordy(20_000)).problems.join()).toContain('MAGI-2.5 最多 20000 个');
});

test('双人两个镜头：按官方指南的写法，台词逐字，角色名换成固定身份，切点写明', () => {
  const { request, problems } = prepare(dialogue);
  expect(problems).toEqual([]);
  expect(request.durationSeconds).toBe(8);
  const lines = request.prompt.split('\n');
  const process = lines.slice(lines.indexOf('【分镜过程】') + 1, lines.indexOf('【声音】') - 1);
  expect(process).toEqual([
    '镜头 1｜0–4 秒',
    '近景。画面里有人物1、人物2。人物1看着人物2。摄影机小幅度缓慢向前推近。',
    '第 0.3 秒到第 1.8 秒，人物1开口说：“陆沉，你说过会等我的！”语气：克制。口型和 @音频1 里的这一句同步，嘴部没有遮挡。其他人闭着嘴听。',
    '镜头 2｜4–8 秒',
    '第 4 秒硬切。画面里有人物2。起风。',
    '第 4.3 秒到第 5.8 秒，人物2的画外音：“我等了，整整三年……”画面里的人都闭着嘴，不对口型。',
  ]);
  expect(request.prompt).toContain('@图4（正面）、@图5（脸部特写）、@图6（侧面）：都是人物2');
  expect(request.prompt).toContain('@图7（全景）：场景');
  expect(request.prompt.replace(/“[^”]*”/g, '')).not.toMatch(/阿栀|陆沉/);
  expect(request.materials.at(-1)).toMatchObject({ kind: 'audio' });
});

test('只填最少内容也能生成，空的字段不留下空的说明', () => {
  const { request, problems, notes } = prepare(segment());
  expect({ problems, notes }).toEqual({ problems: [], notes: [] });
  expect(request.prompt).toContain('一镜到底');
  expect(request.prompt).toContain('没有人开口说话');
  expect(request.prompt).not.toMatch(/@音频|机位：|构图：|语气|：。|。。|undefined|null/);
});

test('提交前的检查能查出台词、时间、编号和角色名被改动', () => {
  const { request } = prepare(dialogue);
  const check = (prompt: string) => checkPrompt(MAGI_2_PROMPT, dialogue, { ...request, prompt });
  expect(check(request.prompt)).toEqual([]);
  const tamper = (from: string, to: string) => {
    expect(request.prompt).toContain(from);
    return check(request.prompt.replaceAll(from, to)).join();
  };
  expect(tamper('等我的！', '等我的。')).toContain('缺少这句台词');
  expect(tamper('｜4–8 秒', '｜4.5–8 秒')).toContain('没有首尾相接');
  expect(tamper('｜4–8 秒', '｜4–9 秒')).toContain('总时长和请求的 8 秒不一致');
  expect(tamper('@图7', '@图8')).toContain('图片编号');
  expect(tamper('@音频1', '音频')).toContain('音频编号');
  expect(tamper('人物1看着', '阿栀看着')).toContain('漏进了角色名：阿栀');
});

test('有画外音时不写“无旁白”，没有时才写', () => {
  expect(prepare(dialogue).request.prompt).toContain('除了上面写明的画外音，没有别的旁白');
  expect(prepare(dialogue).request.prompt).not.toContain('无旁白');
  const spoken = segment({
    characters: [person('阿栀')],
    shots: [shot(1, { cast: ['阿栀'], lines: [line('阿栀', '你来了。')] })],
  });
  expect(prepare(spoken).request.prompt).toContain('无旁白');
});

test.each(['@图2', '@图片2', '@音频3'])('动作里写了不存在的素材编号 %s，写明在哪里', (ref) => {
  const written = segment({ shots: [shot(1, { action: `门开了，像${ref}那样` })] });
  expect(prepare(written).problems.join()).toContain(`镜头 1 的动作里写了“${ref}”`);
  // 有这么多张图时，写了也不算错。
  const { location } = segment();
  const images = [...location.images, picture('角度', 'other' as const)];
  const enough = segment({ ...written, location: { ...location, images } });
  expect(prepare(enough).problems.length).toBe(ref.includes('图') ? 0 : 1);
});

test('能到 30 秒、10 张图；超过时说明', () => {
  const long = (durationMs: number) => prepare(segment({ shots: [shot(1, { durationMs })] }));
  expect(long(30_000).problems).toEqual([]);
  expect(long(31_000).problems.join()).toContain('30');
  expect(long(3000).problems.join()).toContain('4');

  const { location } = segment();
  const images = [
    ...location.images,
    ...Array.from({ length: 12 }, (_, index) => picture(`角度${index}`, 'other' as const)),
  ];
  const { request, problems } = prepare(segment({ location: { ...location, images } }));
  expect(problems).toEqual([]);
  expect(request.materials.filter(({ kind }) => kind === 'image')).toHaveLength(10);
});
