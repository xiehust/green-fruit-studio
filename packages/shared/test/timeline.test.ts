import { expect, test } from 'vitest';
import {
  cutOf,
  layOutLines,
  layOutShots,
  SPEECH_GAP_MS,
  SPEECH_LEAD_MS,
  SPEECH_TAIL_MS,
  shotIndexAt,
  timelineStateOf,
} from '../src/index.ts';

const shot = (durationMs: number, ...lines: number[]) => ({
  durationMs,
  lines: lines.map((one) => ({ durationMs: one })),
});

test('镜头首尾相接，台词从镜头开头依次排开，前后和中间留空隙', () => {
  expect(layOutShots([shot(5000, 1800, 1000), shot(4000), shot(3000, 500)])).toEqual([
    {
      startMs: 0,
      endMs: 5000,
      extendedMs: 0,
      lines: [
        { startMs: 300, endMs: 2100 },
        { startMs: 2400, endMs: 3400 },
      ],
    },
    { startMs: 5000, endMs: 9000, extendedMs: 0, lines: [] },
    { startMs: 9000, endMs: 12_000, extendedMs: 0, lines: [{ startMs: 9300, endMs: 9800 }] },
  ]);
  expect(layOutShots([])).toEqual([]);
});

test('台词念不完时，镜头延长到念完，后面的跟着往后移；多出不到 0.1 秒的补成 0.1 秒', () => {
  const [first, second] = layOutShots([shot(2000, 1801), shot(4000, 100)]);
  // 300 + 1801 + 200 = 2301，比镜头长。
  expect(first).toMatchObject({ endMs: 2400, extendedMs: 400 });
  expect(second).toMatchObject({ startMs: 2400, endMs: 6400, lines: [{ startMs: 2700 }] });
});

test('刚好念得完时不延长', () => {
  const exact = 4000 - SPEECH_LEAD_MS - SPEECH_TAIL_MS;
  expect(layOutShots([shot(4000, exact)])[0]).toMatchObject({ endMs: 4000, extendedMs: 0 });
  expect(layOutShots([shot(4000, exact + 1)])[0]).toMatchObject({ endMs: 4100, extendedMs: 100 });
});

test('随便多少个镜头：不重叠、没有空隙，每句台词都在自己的镜头里念完', () => {
  let seed = 7;
  const random = (max: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % max;
  };
  for (let round = 0; round < 300; round += 1) {
    const shots = Array.from({ length: 1 + random(60) }, () =>
      shot(100 + random(100) * 100, ...Array.from({ length: random(6) }, () => random(4000))),
    );
    const timings = layOutShots(shots);
    let end = 0;
    for (const [index, { startMs, endMs, extendedMs, lines }] of timings.entries()) {
      expect(startMs).toBe(end);
      expect(endMs - startMs).toBe((shots[index]?.durationMs ?? 0) + extendedMs);
      let from = startMs + SPEECH_LEAD_MS;
      for (const line of lines) {
        expect(line.startMs).toBe(from);
        from = line.endMs + SPEECH_GAP_MS;
        expect(line.endMs + SPEECH_TAIL_MS).toBeLessThanOrEqual(endMs);
      }
      end = endMs;
    }
  }
});

test('没有台词时不需要时间', () => {
  expect(layOutLines(1000, [])).toEqual({ lines: [], neededMs: 0 });
});

const video = (durationMs: number, ...shots: number[]) => ({
  durationMs,
  shots: shots.map((one, index) => ({ id: `镜头${index + 1}`, durationMs: one })),
});

test('只有一个镜头的视频从头放；比镜头长时裁掉后面，比镜头短时放到文件结尾', () => {
  expect(cutOf(video(5000, 5000), '镜头1', 5000)).toEqual({ fromMs: 0, toMs: 5000 });
  expect(cutOf(video(5000, 5000), '镜头1', 3000)).toEqual({ fromMs: 0, toMs: 3000 });
  expect(cutOf(video(5000, 5000), '镜头1', 8000)).toEqual({ fromMs: 0, toMs: 5000 });
  // 文件比要的短一点或长一点。
  expect(cutOf(video(4958, 5000), '镜头1', 5000)).toEqual({ fromMs: 0, toMs: 4958 });
  expect(cutOf(video(5042, 5000), '镜头1', 5200)).toEqual({ fromMs: 0, toMs: 5042 });
});

test('合成一段的镜头各用自己的那一截，按生成时的时长算，不会放到下一个镜头里去', () => {
  const merged = video(9000, 3000, 4000, 2000);
  expect(cutOf(merged, '镜头1', 3000)).toEqual({ fromMs: 0, toMs: 3000 });
  expect(cutOf(merged, '镜头2', 4000)).toEqual({ fromMs: 3000, toMs: 7000 });
  expect(cutOf(merged, '镜头3', 2000)).toEqual({ fromMs: 7000, toMs: 9000 });
  // 台词变长，镜头延长了：停在自己的最后一帧。
  expect(cutOf(merged, '镜头1', 5000)).toEqual({ fromMs: 0, toMs: 3000 });
  // 现在的镜头改短了，后面的那一截位置不变。
  expect(cutOf(merged, '镜头2', 1000)).toEqual({ fromMs: 3000, toMs: 4000 });
});

test('视频里没有这个镜头，或者文件太短放不到它，就不能用', () => {
  expect(cutOf(video(5000, 5000), '后来合进来的', 5000)).toBeNull();
  expect(cutOf(video(2900, 3000, 4000), '镜头2', 4000)).toBeNull();
});

test('时间点落在哪个镜头：正好在分界上算后一个，超过结尾算最后一个', () => {
  const shots = layOutShots([shot(1000), shot(2000), shot(3000)]);
  expect([-5, 0, 999, 1000, 2999, 3000, 6000, 9000].map((ms) => shotIndexAt(shots, ms))).toEqual([
    0, 0, 0, 1, 1, 2, 2, 2,
  ]);
  expect(shotIndexAt([], 0)).toBe(-1);
});

test('时间条的颜色：停下来等人的先显示，其次是正在生成的', () => {
  const at = (changes: Partial<Parameters<typeof timelineStateOf>[0]>) =>
    timelineStateOf({
      stage: 'not_generated',
      active: null,
      attentionJobId: null,
      failure: null,
      ...changes,
    });
  expect(at({})).toBe('none');
  expect(at({ stage: 'no_speech' })).toBe('none');
  expect(at({ active: 'busy' })).toBe('busy');
  expect(at({ stage: 'selected', active: 'waiting' })).toBe('busy');
  expect(at({ stage: 'selected' })).toBe('selected');
  expect(at({ stage: 'to_select' })).toBe('todo');
  expect(at({ stage: 'expired' })).toBe('todo');
  expect(at({ stage: 'selected', active: 'busy', attentionJobId: 'x' })).toBe('todo');
  const failure = { jobId: 'x', kind: 'video', problem: '', stopped: false } as const;
  expect(at({ failure })).toBe('todo');
  // 又有了选用的，之前那次失败就不用管了。
  expect(at({ stage: 'selected', failure })).toBe('selected');
});
