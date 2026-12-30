import { expect, test } from 'vitest';
import {
  findVideoModel,
  modeOf,
  type VideoInput,
  type VideoModel,
  withSeed,
} from '../src/index.ts';
import { checkPrompt, prepareVideo } from '../src/segment-video.ts';
import { selfHostedPrompt } from '../src/self-hosted-magi-2.ts';
import { line, person, segment, shot } from './fixtures.ts';

const MODEL = findVideoModel('self-hosted-magi-2') as VideoModel;

const dialogue = segment({
  characters: [person('阿栀'), person('陆沉')],
  shots: [
    shot(7, {
      durationMs: 4000,
      size: 'medium_close',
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
const processOf = (prompt: string) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf('【分镜过程】') + 1, lines.indexOf('【声音】') - 1);
};

test('不收钱，但不是模拟的；用自己的接口', () => {
  expect(MODEL).toMatchObject({ simulated: false, free: true, protocol: 'self_hosted_magi' });
  expect(modeOf(MODEL, 'batch').mode).toBe('realtime');
  expect(modeOf(MODEL, null).cents({ seconds: 30, images: 10 })).toBe(0);
});

test('锁住录音：台词逐字写进提示词，录音没有编号，图片统一写成 ref_1、ref_2', () => {
  const { request, problems } = MODEL.prepare(dialogue);
  expect(problems).toEqual([]);
  expect(processOf(request.prompt)).toEqual([
    '镜头 1｜0–4 秒',
    '近景。画面里有人物1、人物2。人物1看着人物2。',
    '第 0.3 秒到第 1.8 秒，人物1 speaks in Mandarin Chinese: “陆沉，你说过会等我的！”语气：克制。口型逐字对上，嘴部没有遮挡。其他人闭着嘴听。',
    '镜头 2｜4–8 秒',
    '第 4 秒硬切。画面里有人物2。起风。',
    '第 4.3 秒到第 5.8 秒，画外音，说话的人不在画面里：人物2 speaks in Mandarin Chinese: “我等了，整整三年……”画面里的人都闭着嘴。',
  ]);
  expect(request.materials.at(-1)).toMatchObject({ kind: 'audio', locked: true });
  const images = request.materials.length - 1;
  expect(request.prompt).toContain(`ref_${images}（全景）：场景`);
  expect(request.prompt).not.toContain(`ref_${images + 1}`);
  expect(request.prompt.replace(/“[^”]*”/g, '')).not.toMatch(/阿栀|陆沉/);
});

test('不发录音时，提示词不变，只是少一份素材', () => {
  const locked = MODEL.prepare(dialogue).request;
  const silent = MODEL.prepare(dialogue, { withoutSpeech: true }).request;
  expect(silent.prompt).toBe(locked.prompt);
  expect(silent.materials).toEqual(locked.materials.slice(0, -1));
});

test('退回只参考音色：每个说话的人一段，编号接在图片后面，写明照谁的声音念', () => {
  const spec = selfHostedPrompt('voices');
  const { request, problems } = prepareVideo(spec, dialogue);
  expect(problems).toEqual([]);
  const voices = request.materials.filter(({ kind }) => kind === 'audio');
  expect(voices).toMatchObject([
    { clips: ['陆沉，你说过会等我的！音频'] },
    { clips: ['我等了，整整三年……音频'] },
  ]);
  const images = request.materials.length - voices.length;
  expect(request.prompt).toContain(`ref_${images + 1}：人物1的声音样本`);
  expect(request.prompt).toContain(
    `人物2 speaks in Mandarin Chinese, in the voice of ref_${images + 2}: “我等了`,
  );
  // 不发时也不能提到它们。
  const silent = prepareVideo(spec, dialogue, { withoutSpeech: true });
  expect(silent.problems).toEqual([]);
  expect(silent.request.prompt).not.toMatch(/声音样本|in the voice of/);
});

test('提交前的检查能查出编号被改动，人自己写的编号也会说明在哪里', () => {
  const { request } = MODEL.prepare(dialogue);
  const spec = selfHostedPrompt('locked');
  const check = (prompt: string) => checkPrompt(spec, dialogue, { ...request, prompt }).join();
  expect(check(request.prompt)).toBe('');
  expect(check(request.prompt.replaceAll('ref_2', 'ref_12'))).toContain('素材编号');
  const written = segment({ shots: [shot(1, { action: '像 ref_9 那样' })] });
  expect(MODEL.prepare(written).problems.join()).toContain('镜头 1 的动作里写了“ref_9”');
});

test('每次提交换一个种子，别的模型不变', () => {
  const input = { request: { prompt: '' } } as VideoInput;
  const seeds = Array.from({ length: 5 }, () => withSeed(MODEL, input).request.seed);
  expect(new Set(seeds).size).toBe(5);
  for (const seed of seeds) expect(Number.isInteger(seed)).toBe(true);
  expect(withSeed(findVideoModel('magi-2') as VideoModel, input)).toBe(input);
});

test('录音会晚一点才开口：现在装得下、推迟之后会被切掉的，提醒改成几秒；太长了就请减少台词', () => {
  const alone = (durationMs: number, speechMs: number) =>
    segment({
      characters: [person('阿栀')],
      shots: [
        shot(1, {
          durationMs,
          cast: ['阿栀'],
          lines: [line('阿栀', '末班车，还有七分钟。', { durationMs: speechMs })],
        }),
      ],
    });
  const late = (one: ReturnType<typeof alone>, options = {}) =>
    MODEL.prepare(one, options).notes.filter((note) => note.includes('才开口'));
  // 0.3 + 3.4 + 0.2 秒，4 秒的镜头正好装得下，推迟 1.1 秒就不行。
  expect(late(alone(4000, 3400))).toEqual([
    '视频里的人可能会晚 1 秒左右才开口，镜头 1 的结尾留得不够，最后几个字会被切掉。建议把时长改成 5',
  ]);
  expect(late(alone(5000, 3400))).toEqual([]);
  const longest = MODEL.capabilities.maxSeconds * 1000;
  expect(late(alone(longest, longest - 1000))[0]).toContain('建议减少台词');
  // 不发录音的、别的模型，不会推迟。
  expect(late(alone(4000, 3400), { withoutSpeech: true })).toEqual([]);
  const other = findVideoModel('simulated-magi-2') ?? findVideoModel('minimax-h3');
  expect(other?.prepare(alone(4000, 3400)).notes.join('') ?? '').not.toContain('才开口');
  // 本来就装不下的，一次就说够，改好之后不会又提醒再加长。
  const { problems, notes } = MODEL.prepare(alone(4000, 3800));
  expect(problems.join('')).toContain('请把时长改成 6');
  expect(notes.join('')).not.toContain('才开口');
  expect(late(alone(6000, 3800))).toEqual([]);
});
