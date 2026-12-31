import { expect, test } from 'vitest';
import {
  type ExportPlan,
  type ExportShot,
  packBytes,
  packEntries,
  toFileName,
  toSrt,
  ZIP_MAX_BYTES,
} from '../src/index.ts';

const shot = (number: number, startMs: number, endMs: number, mediaId?: string): ExportShot => ({
  ...{ shotId: `镜头${number}`, number, startMs, endMs, lines: [] },
  ...{ selected: mediaId !== undefined, expired: false, simulated: false },
  picture: mediaId
    ? { kind: 'video', jobId: `任务 ${mediaId}`, mediaId, fromMs: 0, toMs: endMs - startMs }
    : { kind: 'still', mediaId: '站台的图' },
});
const cue = (key: string, startMs: number) => ({
  ...{ key, mediaId: key, startMs, endMs: startMs + 1000 },
  ...{ offsetMs: 0, lengthMs: null, isCut: false, shotIds: [] },
});
const plan: ExportPlan = {
  ...{ aspectRatio: '9:16', durationMs: 65_300 },
  // 先后和编号不一样；3 和 4 合成一段；最后一个太短，一帧都没有。
  shots: [
    shot(5, 0, 4000, '甲'),
    shot(3, 4000, 9000, '乙'),
    shot(4, 9000, 60_000, '乙'),
    shot(1, 60_000, 65_300),
    shot(2, 65_300, 65_310),
  ],
  cues: [cue('一', 300), cue('二', 61_240)],
  captions: [
    { key: 'a', startMs: 300, endMs: 1300, lines: ['末班车，', '还有七分钟。'] },
    { key: 'b', startMs: 3_661_240, endMs: 3_662_005, lines: ['好。'] },
  ],
  captionStyle: { size: 'medium', place: 'low' },
  music: { mediaId: '音乐文件', fromMs: 12_000, startMs: 0, endMs: 65_300, levels: [] },
  ...{ brightness: [], labeled: false },
  pack: {
    ...{ work: '雨夜/站台', episode: '第 1 集 · 重逢', music: '雨 夜' },
    voices: [
      { shots: [5], speaker: '阿栀', text: '末班车？../还有: 七分钟' },
      { shots: [3, 4], speaker: '', text: '视频自己的声音' },
    ],
    candidates: { '任务 甲': 2, '任务 乙': 1 },
  },
};

test('镜头照先后编号，写着自己的编号；同一个原片只放一份；一帧都没有的不要', () => {
  const entries = packEntries(plan, new Date(2026, 11, 30, 9, 5));
  expect(entries.map(({ name }) => name)).toEqual([
    '说明.txt',
    '镜头/01 镜头5.mp4',
    '镜头/02 镜头3.mp4',
    '镜头/03 镜头4.mp4',
    '镜头/04 镜头1.mp4',
    '整集声音（没有音乐）.wav',
    '整集音乐.wav',
    '字幕.srt',
    '配音/01 镜头5 阿栀 末班车？.. 还有 七分钟.wav',
    '配音/02 镜头3、4 视频自己的声音.wav',
    '原片/镜头5 候选2',
    '原片/镜头3、4 候选1',
    '原片/镜头1 地点图',
    '原片/音乐 雨 夜',
  ]);
  const [about] = entries;
  if (about?.source.kind !== 'text') throw new Error('没有说明');
  const { text } = about.source;
  expect(text).toContain('《雨夜/站台》第 1 集 · 重逢');
  expect(text).toContain('比例选 9:16，帧率选 25');
  expect(text).toContain('01  0:00.00–0:04.00  镜头 5，候选 2\r\n');
  expect(text).toContain('04  1:00.00–1:05.30  镜头 1，没有视频，用地点图代替');
  expect(text).toContain('01  0:00.30 开始  镜头 5  阿栀：末班车？../还有: 七分钟');
  expect(text).toContain('雨 夜，从它的 0:12.00 开始放');
});

test('没有图也没有视频的镜头照实写；说明里写明声音没有调过响度；很长的一集算得出放不下', () => {
  const blank = { ...plan, shots: [{ ...shot(1, 0, 4000), picture: { kind: 'blank' as const } }] };
  const [about] = packEntries(blank, new Date());
  const text = JSON.stringify(about);
  expect(text).toContain('镜头 1，没有视频，也没有地点图，是黑的');
  expect(text).not.toContain('用地点图代替');
  expect(text).toContain('声音没有调到平台常用的响度');

  const minutes = (count: number) => ({ durationMs: count * 60_000 });
  expect(packBytes(minutes(5), 500_000_000)).toBeLessThan(ZIP_MAX_BYTES);
  expect(packBytes(minutes(5), 4_000_000_000)).toBeGreaterThan(ZIP_MAX_BYTES);
  expect(packBytes(minutes(60), 0)).toBeGreaterThan(ZIP_MAX_BYTES);
});

test('现场声和环境声合成整集一条，不一句一句地分开；配音的编号和说的话还对得上', () => {
  const bed = { ...cue('风', 0), layer: 'bed' as const };
  const { pack } = plan;
  if (!pack) throw new Error('没有');
  const [one, two] = plan.cues as [(typeof plan.cues)[number], (typeof plan.cues)[number]];
  const other = { shots: [], speaker: '', text: '不该出现' };
  const layered: ExportPlan = {
    ...plan,
    cues: [one, bed, two],
    pack: { ...pack, voices: [pack.voices[0] ?? other, other, pack.voices[1] ?? other] },
  };
  const entries = packEntries(layered, new Date());
  const names = entries.map(({ name }) => name);
  expect(names).toContain('整集现场声.wav');
  expect(names.filter((name) => name.startsWith('配音/'))).toEqual(
    packEntries(plan, new Date())
      .map(({ name }) => name)
      .filter((name) => name.startsWith('配音/')),
  );
  expect(entries.flatMap(({ source }) => (source.kind === 'voice' ? source.cue : []))).toEqual([
    0, 2,
  ]);
  const text = JSON.stringify(entries[0]);
  expect(text).toContain('整集现场声.wav');
  expect(text).not.toContain('不该出现');
});

test('没有音乐、没有台词时，包里和说明里都不提', () => {
  const { pack } = plan;
  if (!pack) throw new Error('没有');
  const silent = { ...plan, cues: [], captions: [], music: null, pack: { ...pack, voices: [] } };
  const entries = packEntries(silent, new Date());
  expect(entries.map(({ name }) => name).filter((name) => !/^(镜头|原片)\//.test(name))).toEqual([
    '说明.txt',
  ]);
  const text = JSON.stringify(entries[0]);
  for (const word of ['字幕.srt', '整集音乐', '整集声音', '现场声'])
    expect(text).not.toContain(word);
});

test('字幕写成 SRT，断行和画面上的一样，超过一小时也对', () => {
  expect(toSrt(plan.captions)).toBe(
    [
      ...['1', '00:00:00,300 --> 00:00:01,300', '末班车，', '还有七分钟。', ''],
      ...['2', '01:01:01,240 --> 01:01:02,005', '好。', '', ''],
    ].join('\r\n'),
  );
});

test('文件名：各个系统不能用的字都去掉，跑不到别的目录，太长的截短', () => {
  expect(toFileName('../../etc/passwd')).toBe('etc passwd');
  expect(toFileName('a\\b:c*d?"<e>|f\u0000\n g')).toBe('a b c d e f g');
  expect(toFileName('...。 . ')).toBe('。');
  expect(toFileName('很长的一句话'.repeat(100), 10)).toBe('很长的一句话很长的一');
  expect(toFileName('///')).toBe('');
});
