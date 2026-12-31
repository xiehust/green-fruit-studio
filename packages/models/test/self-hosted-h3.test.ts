import { expect, test } from 'vitest';
import {
  findVideoModel,
  gapsMs,
  isEnglish,
  keptSpans,
  modeOf,
  type VideoInput,
  type VideoModel,
  withSeed,
} from '../src/index.ts';
import { checkPrompt } from '../src/segment-video.ts';
import { describeMismatch } from '../src/self-hosted/h3.ts';
import { weightsOf } from '../src/self-hosted/weights.ts';
import { outputSeconds, SELF_HOSTED_H3_PROMPT, speak } from '../src/self-hosted-h3.ts';
import { line, person, segment, shot } from './fixtures.ts';

const DRAFT = findVideoModel('self-hosted-fasth3') as VideoModel;
const FINAL = findVideoModel('self-hosted-h3') as VideoModel;

const dialogue = segment({
  characters: [person('阿栀'), person('陆沉')],
  time: '深夜',
  blocking: '阿栀在左，陆沉在右',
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
      durationMs: 4500,
      cast: ['陆沉'],
      lines: [line('陆沉', '我等了——整整三年……', { offscreen: true })],
    }),
    shot(9, { durationMs: 2500 }),
  ],
});
const partOf = (prompt: string, name: string) =>
  prompt.split(`${name}:\n`)[1]?.split('\n\n')[0]?.split('\n') ?? [];

test('两种权重是两个能选的模型，名称写明草稿和定稿；不收钱，用自己的接口', () => {
  expect([DRAFT.label, FINAL.label]).toEqual(['自部署 H3（草稿）', '自部署 H3（定稿）']);
  for (const model of [DRAFT, FINAL]) {
    expect(model).toMatchObject({ simulated: false, free: true, protocol: 'self_hosted_h3' });
    expect(modeOf(model, null).cents({ seconds: 15, images: 9 })).toBe(0);
    const input = { request: { prompt: '' } } as VideoInput;
    expect(withSeed(model, input).request.seed).not.toBe(withSeed(model, input).request.seed);
  }
});

test('照官方的六段写：说明用英文，主人写的照原样；人和地点编成 Subject，图编成 Picture', () => {
  const { request, problems } = FINAL.prepare(dialogue);
  expect(problems).toEqual([]);
  const { prompt } = request;
  expect(prompt.match(/^[a-z_]+:$/gm)).toEqual([
    ...['subject_definitions:', 'summary:', 'retention_analysis:', 'detailed_description:'],
    ...['overall_soundscape:', 'non_diegetic_music:'],
  ]);
  const [one, two, place] = partOf(prompt, 'subject_definitions');
  expect(one).toMatch(
    /^<Subject 1> is one person shown in <Picture 1> \(full-body front view\), .*左眼下有一颗痣。 白衬衫。$/,
  );
  expect(two).toContain('<Subject 2> is one person shown in <Picture 4>');
  expect(place).toContain('<Subject 3> is the location shown in <Picture 7> (wide view)');
  expect(partOf(prompt, 'summary')[0]).toMatch(/^\[reference generation\] A vertical 9:16 video/);
  expect(partOf(prompt, 'retention_analysis')[1]).toMatch(
    /^<Subject 2> \(appears in \[Shot 1\], \[Shot 2\]\): fully_preserved - /,
  );
  const [opening, ...shots] = partOf(prompt, 'detailed_description');
  expect(opening).toContain('Time and light: 深夜。');
  expect(opening).toContain('<Subject 1>在左，<Subject 2>在右。');
  expect(opening).toContain('The video runs for exactly 11 seconds.');
  expect(shots).toEqual([
    '[Shot 1] A medium close-up shows <Subject 1> and <Subject 2> in <Subject 3>. Action: <Subject 1>看着<Subject 2>。 The camera pushes in. From 00:00.300 to 00:01.800, <Subject 1> (S1) says (delivery: 克制), <d>[Chinese] 陆沉，你说过会等我的！</d> The mouth is unobstructed and matches every word. The others listen with their mouths closed.',
    '[Shot 2] At 00:04.000, the shot cuts to a shot of <Subject 2> in <Subject 3>. Action: 起风。 From 00:04.300 to 00:05.800, <Subject 2> (S2) is heard as an off-screen voice-over, <d>[Chinese] 我等了，整整三年。</d> Everyone in frame keeps their mouth closed.',
    '[Shot 3] At 00:08.500, the shot cuts to a shot of <Subject 3> with no people in frame. Action: 起风。',
  ]);
  expect(partOf(prompt, 'non_diegetic_music')).toEqual(['N/A']);
  // 锁住的录音没有编号，也没有别的指法混进来。
  expect(prompt).not.toMatch(/<Audio|人物\d|@图/);
  expect(prompt.replace(/<d>.*?<\/d>/g, '')).not.toMatch(/阿栀|陆沉/);
  expect(request.materials.at(-1)).toMatchObject({ kind: 'audio', locked: true });
});

test('只有声音的人不编成 Subject；没有台词时写明没有人说话', () => {
  const offscreen = segment({
    characters: [person('阿栀'), { ...person('陆沉'), look: null }],
    shots: [
      shot(1, {
        cast: ['阿栀'],
        action: '阿栀听见陆沉的声音',
        lines: [line('陆沉', '是我。', { offscreen: true })],
      }),
    ],
  });
  const { prompt } = DRAFT.prepare(offscreen).request;
  expect(prompt).toContain('the unseen speaker 1 is only heard and never appears.');
  expect(prompt).toContain('Action: <Subject 1>听见the unseen speaker 1的声音。');
  expect(prompt).toContain(
    'the unseen speaker 1 (S1) is heard off-screen, <d>[Chinese] 是我。</d>',
  );
  const silent = DRAFT.prepare(segment());
  expect(silent.problems).toEqual([]);
  expect(silent.request.prompt).toContain('No one speaks and there is no narration.');
  // 不锁一段静音的话，它会把人物的外貌念出来。
  expect(silent.request.materials.at(-1)).toMatchObject({ locked: true, silent: true });
  const untold = DRAFT.prepare(dialogue, { withoutSpeech: true });
  expect(untold.problems).toEqual([]);
  expect(untold.request.materials.at(-1)).toMatchObject({ silent: true });
  expect(DRAFT.prepare(dialogue).request.materials.at(-1)).not.toHaveProperty('silent');
});

test.each([
  ['等等我～～', '<d>[Chinese] 等等我。</d>'],
  ['什么？！', '<d>[Chinese] 什么？</d>'],
  ['……是你——你来了', '<d>[Chinese] 是你，你来了。</d>'],
  ['他说：“走吧。”', '<d>[Chinese] 他说：“走吧。”</d>'],
  ['Wait... what?', '<d>[English] Wait, what?</d>'],
  ['ありがとう', '<d>[Japanese] ありがとう。</d>'],
  ['给你😀</d>', '<d>[Chinese] 给你/d。</d>'],
])('台词的字不改，只理标点：%s', (text, written) => {
  expect(speak(text)).toBe(written);
});

test('提交前的检查能查出被改动的编号、台词和时间', () => {
  const { request } = FINAL.prepare(dialogue);
  const check = (from: string, to: string) =>
    checkPrompt(SELF_HOSTED_H3_PROMPT, dialogue, {
      ...request,
      prompt: request.prompt.replaceAll(from, to),
    }).join();
  expect(check('<Picture 2>', '<Picture 2>')).toBe('');
  expect(check('<Picture 2>', '<Picture 12>')).toContain('图片编号');
  expect(check('整整三年', '整整两年')).toContain('缺少这句台词');
  expect(check('exactly 11 seconds', 'exactly 12 seconds')).toContain('总时长');
  expect(check('\n[Shot 2] At', '\nAt')).toContain('首尾相接');
  const written = segment({ shots: [shot(1, { action: '像 <Picture 9> 那样' })] });
  expect(FINAL.prepare(written).problems.join()).toContain('镜头 1 的动作里写了“<Picture 9>”');
});

test('4 到 15 秒，最多 9 张图；录音锁住不会推迟，不用提醒加长', () => {
  const alone = (durationMs: number) => segment({ shots: [shot(1, { durationMs })] });
  expect(FINAL.prepare(alone(3000)).problems.join()).toContain('4 到 15 的整数秒');
  expect(FINAL.prepare(alone(16000)).problems.join()).toContain('4 到 15 的整数秒');
  const tight = segment({
    characters: [person('阿栀')],
    shots: [
      shot(1, {
        durationMs: 4000,
        cast: ['阿栀'],
        lines: [line('阿栀', '好。', { durationMs: 3400 })],
      }),
    ],
  });
  expect(FINAL.prepare(tight).notes.join()).not.toContain('才开口');
  const crowd = segment({ characters: ['甲', '乙', '丙', '丁'].map(person) });
  const { materials } = FINAL.prepare(crowd).request;
  expect(materials.filter(({ kind }) => kind === 'image')).toHaveLength(9);
});

test('成片的帧数往上取整；录音写进表单不超过 1 MB', () => {
  expect(outputSeconds(5) * 24).toBeCloseTo(124);
  expect(outputSeconds(6) * 24).toBeCloseTo(158);
  expect(outputSeconds(8) * 24).toBeCloseTo(192);
  for (let seconds = 4; seconds <= 15; seconds += 1) {
    const total = seconds + (FINAL.lockedSound?.tailMs ?? 0) / 1000;
    // 盖得住多出来的几帧。
    expect(total).toBeGreaterThan(outputSeconds(seconds));
    const rate = FINAL.lockedSound?.sampleRate(total) ?? 0;
    expect(((total * rate * 2 + 100) * 4) / 3).toBeLessThan(1024 * 1024 - 1000);
  }
  expect(FINAL.lockedSound?.sampleRate(5)).toBe(32_000);
});

test.each([
  ['FastVideo/FastVideo-FastH3-Omni-8-Step-V1', 'fast'],
  ['FastVideo/FastH3-Omni-NVFP4-QAD', 'fast'],
  ['MiniMaxAI/MiniMax-H3', 'full'],
  ['/models/MiniMax-H3-Ref2VA', 'full'],
  ['/m/H3/Ref2VA', 'full'],
  ['/m/FastH3-Omni', 'fast'],
  ['/m/H3-Image', 'image'],
  ['MiniMaxAI/MiniMax-H3-Image', 'image'],
  ['/models/MAGI-2', 'other'],
  // 前面的目录里碰巧有这几个字，不算。
  ['/mnt/fast/MiniMax-H3/Ref2VA', 'full'],
  ['/mnt/fast-nvme/H3/Ref2VA', 'full'],
  ['/home/fastuser/MiniMax-H3', 'full'],
  ['/data/h3-image/MiniMax-H3', 'full'],
  ['/mnt/fast/h3', null],
  ['/mnt/fast/Ref2VA', null],
  ['/data/wan/weights', null],
  ['/opt/taiwan/ref2va', null],
  ['/models/h3', null],
  ['/data/weights', null],
])('从名称认出是哪一种权重：%s', (name, weights) => {
  expect(weightsOf([name])).toBe(weights);
});

test('机器上的和选的对不上时说清该选哪个；认不出来的不拦', () => {
  expect(describeMismatch('full', ['FastVideo/FastH3'])).toBe(
    '机器上现在是 FastH3（草稿），这里选的是“自部署 H3（定稿）”。请改选“自部署 H3（草稿）”，或者在机器上换成原版 H3（定稿）',
  );
  expect(describeMismatch('full', ['MiniMaxAI/MiniMax-H3'])).toBeNull();
  expect(describeMismatch('full', ['/mnt/fast/MiniMax-H3/Ref2VA'])).toBeNull();
  expect(describeMismatch('fast', ['/data/weights'])).toBeNull();
  expect(describeMismatch('fast', [])).toBeNull();
});

test('补声音的提示词只有英文，写明没有人声、没有音乐；草稿的权重不支持', () => {
  const { sound } = FINAL;
  if (!sound) throw new Error('没有');
  const field = sound.writeField({
    ...{ sounds: ['boots on gravel. ', 'a cloak snapping'], styleType: 'realistic' },
  });
  expect(field).toContain('in order: boots on gravel; then a cloak snapping.');
  const bed = sound.writeBed({ sound: 'cold wind', aspectRatio: '9:16', styleType: 'anime' });
  expect(bed).toContain('A vertical 9:16 video');
  for (const prompt of [field, bed]) {
    expect(isEnglish(prompt)).toBe(true);
    expect(prompt).toContain('No speech, no voices');
    expect(prompt).toContain('No music');
  }
  expect(DRAFT.sound).toBeUndefined();
  expect(['cold wind, 3 stones…', 'été'].map(isEnglish)).toEqual([true, true]);
  expect(['风声', 'wind 風', 'ветер'].map(isEnglish)).toEqual([false, false, false]);
});

test('照标准音重说的提示词：台词以外只有英文；本人的几句才照标准音，别人的只写谁在说；画外音写明没有动嘴', () => {
  const { sound } = FINAL;
  if (!sound) throw new Error('没有');
  const line = { tone: '', offscreen: false, startMs: 560, endMs: 3970 };
  const lines = [
    { ...line, lineId: 'a', characterId: '甲', text: '你来了……', tone: 'quiet, relieved.' },
    {
      ...{ ...line, lineId: 'b', characterId: '乙', text: '嗯。', offscreen: true },
      ...{ startMs: 4500, endMs: 5200 },
    },
  ];
  const write = (speakerId: string) =>
    sound.writeVoice({
      ...{ sounds: ['boots on gravel. ', ''], speakerId, lines },
      ...{ styleType: 'realistic', aspectRatio: '9:16' },
    });
  const own = write('甲');
  expect(own).toContain(
    'From 00:00.560 to 00:03.970, <Subject 2> (S1) says (quiet, relieved), using the voice timbre of <Audio 1>, <d>[Chinese] 你来了。</d>',
  );
  expect(own).toContain(
    'From 00:04.500 to 00:05.200, a different person with a clearly different voice (S2) says as a voice heard over the picture while no lips move, <d>[Chinese] 嗯。</d>',
  );
  expect(own).toContain('<Subject 2> is the speaking person in <Picture 1>.');
  expect(own).toContain('without copying its words');
  expect(own).toContain('natural sound: boots on gravel.');
  const other = write('乙');
  expect(other).toContain('never seen speaking');
  expect(other.match(/timbre of <Audio 1>, <d>/g)).toHaveLength(1);
  for (const prompt of [own, other]) {
    expect(isEnglish(prompt.replace(/<d>.*?<\/d>/g, ''))).toBe(true);
    expect(prompt).toContain('No music');
  }
  // 没有写要有什么声音的也能做。
  const plain = sound.writeVoice({
    ...{ sounds: ['', ''], speakerId: '甲', lines, styleType: 'anime', aspectRatio: '16:9' },
  });
  expect(plain).toContain('footsteps, cloth');
});

test('说话的前后各多留一点，挨着的连成一段；空的地方算得出有多少', () => {
  const spoken = [
    { startMs: 50, endMs: 1000 },
    { startMs: 1150, endMs: 2000 },
    { startMs: 3000, endMs: 4000 },
  ];
  expect(keptSpans(spoken)).toEqual([
    { startMs: 0, endMs: 2120 },
    { startMs: 2920, endMs: 4120 },
  ]);
  expect(gapsMs(spoken, 5000)).toBe(5000 - 2120 - 1200);
  expect(gapsMs(spoken, 4000)).toBe(800);
});
