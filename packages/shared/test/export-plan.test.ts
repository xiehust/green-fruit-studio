import { expect, test } from 'vitest';
import {
  compareExports,
  type ExportPlan,
  type ExportShot,
  exportContent,
  frameAt,
  mediaIdsOf,
  piecesOf,
} from '../src/index.ts';

const shot = (number: number, startMs: number, endMs: number): ExportShot => ({
  ...{ shotId: `镜头${number}`, number, startMs, endMs, lines: ['你来了。'] },
  ...{ selected: true, expired: false, simulated: false },
  picture: {
    ...{ kind: 'video', jobId: `任务${number}`, mediaId: `视频${number}` },
    ...{ fromMs: 0, toMs: endMs - startMs },
  },
});
const cue = (number: number, startMs: number) => ({
  ...{ key: `台词${number}`, mediaId: `配音${number}`, startMs, endMs: startMs + 1000 },
  ...{ offsetMs: 0, lengthMs: null, isCut: false, shotIds: [`镜头${number}`] },
});
const base: ExportPlan = {
  ...{ aspectRatio: '9:16', durationMs: 9000 },
  shots: [shot(1, 0, 4000), shot(2, 4000, 9000)],
  cues: [cue(1, 300), cue(2, 4300)],
  captions: [{ key: 'a', startMs: 300, endMs: 1300, lines: ['你来了。'] }],
  captionStyle: { size: 'medium', place: 'low' },
  music: null,
  brightness: [],
  labeled: true,
};
const without = (plan: ExportPlan, changes: (shot: ExportShot) => Partial<ExportShot>) => ({
  ...plan,
  shots: plan.shots.map((one) => ({ ...one, ...changes(one) })),
});

test('每个镜头一小段，首尾相接，帧数加起来正好；字幕跨过镜头时两边各画一截', () => {
  // 三个切点都不在 25 帧的格子上。
  const plan = {
    ...base,
    durationMs: 5300,
    shots: [shot(1, 0, 1700), shot(2, 1700, 3500), shot(3, 3500, 5300)],
    captions: [{ key: 'a', startMs: 1500, endMs: 2100, lines: ['一'] }],
  };
  const pieces = piecesOf(plan);
  expect(pieces.map(({ startFrame, endFrame }) => [startFrame, endFrame])).toEqual([
    [0, 43],
    [43, 88],
    [88, 133],
  ]);
  expect(pieces.at(-1)?.endFrame).toBe(frameAt(5300, 25));
  expect(pieces.map(({ captions }) => captions.map((c) => [c.startFrame, c.endFrame]))).toEqual([
    [[38, 43]],
    [[43, 53]],
    [],
  ]);
});

test('随便多少个镜头：小段首尾相接，每个切点离原来的时间不到半帧', () => {
  let startMs = 0;
  const shots = Array.from({ length: 200 }, (_, index) => {
    const from = startMs;
    startMs += 500 + ((index * 37) % 50) * 100;
    return shot(index, from, startMs);
  });
  const pieces = piecesOf({ ...base, durationMs: startMs, shots, captions: [] });
  expect(pieces).toHaveLength(200);
  for (const [index, { startFrame, endFrame }] of pieces.entries()) {
    expect(startFrame).toBe(pieces[index - 1]?.endFrame ?? 0);
    expect(Math.abs(endFrame * 40 - (shots[index]?.endMs ?? 0))).toBeLessThanOrEqual(20);
  }
});

test('要用的文件一个不漏，也不重复', () => {
  const music = { mediaId: '音乐', fromMs: 0, startMs: 0, endMs: 9000, levels: [] };
  const shots = [...base.shots, { ...shot(3, 9000, 9500), picture: { kind: 'blank' } as const }];
  expect(mediaIdsOf({ ...base, shots, cues: [...base.cues, cue(1, 2000)], music }).sort()).toEqual(
    ['视频1', '视频2', '配音1', '配音2', '音乐'].sort(),
  );
});

test('和现在的一样：选用、过期、字段的先后变了都不算', () => {
  expect(compareExports(base, base)).toEqual([]);
  const marked = without(base, () => ({ selected: false, expired: true }));
  expect(compareExports(base, marked)).toEqual([]);
  expect(exportContent(marked)).toBe(exportContent(base));
  // 数据库存 JSON 时会改字段的先后。
  const reordered = JSON.parse(JSON.stringify(base), (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).reverse())
      : value,
  );
  expect(compareExports(reordered, base)).toEqual([]);
  expect(exportContent(reordered)).toBe(exportContent(base));
});

test('不一样的写明是哪个镜头、哪里不一样，前面的长短变了不会让后面的都算', () => {
  const [first, second] = base.shots as [ExportShot, ExportShot];
  const now = (changes: Partial<ExportPlan>) => compareExports(base, { ...base, ...changes });
  const replaced = { ...first, picture: { ...shot(9, 0, 4000).picture } };
  expect(now({ shots: [replaced, second] })).toEqual(['换了画面：镜头 1']);
  expect(
    now({
      ...{ durationMs: 8000, shots: [shot(1, 0, 3000), shot(2, 3000, 8000)] },
      cues: [cue(1, 300), cue(2, 3300)],
    }),
  ).toEqual(['裁切或长短变了：镜头 1']);
  expect(now({ shots: [first, { ...second, lines: ['我来了。'] }] })).toEqual(['台词变了：镜头 2']);
  expect(now({ cues: [cue(1, 300), { ...cue(2, 4300), mediaId: '重录的' }] })).toEqual([
    '声音变了：镜头 2',
  ]);
  expect(now({ shots: [first] })).toEqual(['去掉了镜头 2']);
  expect(now({ shots: [...base.shots, shot(3, 9000, 9500)] })).toEqual(['加了镜头 3']);
  const swapped = [shot(2, 0, 5000), shot(1, 5000, 9000)];
  expect(now({ shots: swapped, cues: [cue(2, 300), cue(1, 5300)] })).toEqual(['镜头的先后换过']);
  expect(now({ captions: [] })).toEqual(['字幕的样子变了']);
  expect(now({ captionStyle: { size: 'large', place: 'low' } })).toEqual(['字幕的样子变了']);
  const levels = [{ atMs: 0, level: 0.4 }];
  const music = { mediaId: '音乐', fromMs: 0, startMs: 0, endMs: 9000, levels };
  expect(now({ music })).toEqual(['音乐变了']);
  expect(now({ brightness: [{ atMs: 0, level: 0 }] })).toEqual(['开头结尾的渐变变了']);
  expect(now({ labeled: false })).toEqual(['“AI 生成”的标识变了']);

  // 环境声一直连着：换了、调了音量才说，前面裁短了一点不说。
  const bed = (endMs: number, level = 1) => ({
    ...{ key: `环境声${endMs}`, mediaId: '风声', startMs: 0, endMs, offsetMs: 0, lengthMs: endMs },
    ...{ isCut: true, layer: 'bed' as const, levels: [{ atMs: 300, level }] },
    shotIds: ['镜头1', '镜头2'],
  });
  expect(now({ cues: [...base.cues, bed(9000)] })).toEqual(['环境声变了']);
  const bedded = { ...base, cues: [...base.cues, bed(9000)] };
  const louder = { ...base, cues: [...base.cues, bed(9000, 0.5)] };
  expect(compareExports(bedded, louder)).toEqual(['环境声变了']);
  const shorter = {
    ...{ ...base, durationMs: 8000, shots: [shot(1, 0, 3000), shot(2, 3000, 8000)] },
    cues: [cue(1, 300), cue(2, 3300), bed(8000)],
  };
  expect(compareExports(bedded, shorter)).toEqual(['裁切或长短变了：镜头 1']);
  const field = { ...cue(1, 0), key: '现场声', mediaId: '现场声', layer: 'field' as const };
  expect(now({ cues: [...base.cues, field] })).toEqual(['声音变了：镜头 1']);
});
