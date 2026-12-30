import { expect, test } from 'vitest';
import {
  cutOf,
  type HeardLine,
  layOutLines,
  layOutShots,
  type RespokenLine,
  SPEECH_PAUSE_MS,
  SPEECH_TAIL_MS,
  shotIndexAt,
  timelineStateOf,
  voiceOf,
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
  const exact = 4000 - SPEECH_PAUSE_MS - SPEECH_TAIL_MS;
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
      let from = startMs + SPEECH_PAUSE_MS;
      for (const line of lines) {
        expect(line.startMs).toBe(from);
        from = line.endMs + SPEECH_PAUSE_MS;
        expect(line.endMs + SPEECH_TAIL_MS).toBeLessThanOrEqual(endMs);
      }
      end = endMs;
    }
  }
});

test('每句说之前停多久：第一句从镜头开头算，后面的从前一句说完算；说不完时镜头跟着延长', () => {
  const lines = [
    { durationMs: 1000, pauseMs: 0 },
    { durationMs: 1000, pauseMs: 1500 },
    { durationMs: 500 },
  ];
  const [timing, next] = layOutShots([{ durationMs: 4000, lines }, shot(2000)]);
  expect(timing).toEqual({
    lines: [
      { startMs: 0, endMs: 1000 },
      { startMs: 2500, endMs: 3500 },
      { startMs: 3800, endMs: 4300 },
    ],
    ...{ startMs: 0, endMs: 4500, extendedMs: 500 },
  });
  expect(next?.startMs).toBe(4500);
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

/** 一段生成时的镜头和台词，以及台词在视频里实际的时间。每个镜头写时长，和它的台词从几时说到几时。 */
function made(...plan: [number, ...[number, number][]][]) {
  const shots = plan.map(([durationMs, ...lines], index) => ({
    id: `镜头${index + 1}`,
    durationMs,
    lines: lines.map(([startMs, endMs], at) => ({
      ...{ id: `${index + 1}-${at + 1}`, mediaId: `录音 ${index + 1}-${at + 1}`, startMs, endMs },
    })),
  }));
  const video = {
    durationMs: plan.reduce((sum, [durationMs]) => sum + durationMs, 80),
    simulated: false,
    problem: '',
    shots: shots.map(({ id, durationMs }) => ({ id, durationMs })),
    heard: shots.flatMap(({ lines }) =>
      lines.map(({ id, ...line }) => ({
        lineId: id,
        ...line,
        alike: 0.9,
        missedMs: 0,
        foundAlike: 0.9,
      })),
    ),
  };
  const now = shots.map(({ lines, ...shot }) => ({
    ...shot,
    lines: lines.map(({ id, mediaId }) => ({ id, mediaId, offscreen: false })),
  }));
  return { video, now };
}

test('视频里就是我们的录音：用视频的声音，台词按实际的时间，说晚了的镜头延长到说完', () => {
  const { video, now } = made([5000, [1240, 2060], [2490, 4900]]);
  const { voice, spoken } = voiceOf(video, now);
  expect(voice).toBe('video');
  const lines = [{ durationMs: 1000 }, { durationMs: 2500 }];
  const [timing] = layOutShots([{ durationMs: 5000, lines, spoken: spoken.get('镜头1') }]);
  expect(timing).toEqual({
    startMs: 0,
    endMs: 5100,
    extendedMs: 100,
    lines: [
      { startMs: 1240, endMs: 2060 },
      { startMs: 2490, endMs: 4900 },
    ],
  });
});

test('照着录音重新说了一遍：同样的话、快慢不一样，用视频的声音，按它实际开口的时间；有一句拿不准就都不算', () => {
  // 真的那一条：计划 0.3～4.47 秒和 4.77～6.58 秒，下面是在视频里比出来的。
  const { video, now } = made([8000, [462, 6166], [6063, 7668]]);
  const [one, two] = video.heard.map((line, index) => ({
    ...line,
    ...(index === 0
      ? { alike: 0.32, missedMs: 2100, foundAlike: 0.74 }
      : { alike: 0.72, foundAlike: 0.72 }),
    respoken: {
      ...(index === 0
        ? { startMs: 460, endMs: 4220, recordedMs: 3300, distance: 0.22, extraMs: 400 }
        : { startMs: 6060, endMs: 7680, recordedMs: 1520, distance: 0.32, extraMs: 0 }),
      ...{ stuckMs: 20, missedMs: 20, gaps: 0.15, isApart: true },
    },
  })) as [HeardLine, HeardLine];
  const { voice, spoken } = voiceOf({ ...video, heard: [one, two] }, now);
  expect(voice).toBe('respoken');
  expect(spoken.get('镜头1')).toEqual({
    lines: [
      { startMs: 460, endMs: 4220 },
      { startMs: 6060, endMs: 7680 },
    ],
    neededMs: 7880,
  });
  const why = (line: HeardLine, changes: Partial<RespokenLine>) => {
    const changed = { ...line, respoken: { ...(line.respoken as RespokenLine), ...changes } };
    return voiceOf({ ...video, heard: line === one ? [changed, two] : [one, changed] }, now).voice;
  };
  expect(why(one, { distance: 0.6 })).toBe('unmatched');
  expect(why(one, { stuckMs: 400 })).toBe('unmatched');
  // 最后一个字没有说完。
  expect(why(one, { missedMs: 200 })).toBe('unmatched');
  // 中间少了几个字，前后的字拉长补上了。
  expect(why(one, { gaps: 0.55 })).toBe('respoken');
  expect(why(one, { gaps: 0.6 })).toBe('unmatched');
  expect(why(one, { isApart: false })).toBe('unmatched');
  expect(why(one, { endMs: 6000 })).toBe('unmatched');
  expect(why(one, { endMs: 2800 })).toBe('unmatched');
  // 第二句的录音本身就对得上，只有一两个字时音色分不清也算；但是中间多说了话的不行。
  expect(why(two, { distance: 0.9 })).toBe('respoken');
  expect(why(two, { distance: 0.9, stuckMs: 400 })).toBe('unmatched');
  // 以前比的没有找过，等后台重新比。
  const { respoken, ...before } = one;
  expect(voiceOf({ ...video, heard: [before, two] }, now).voice).toBe('unmatched');
  // 之后换了配音的，视频里的就不是现在的了。
  const changed = now.map((shot) => ({
    ...shot,
    lines: shot.lines.map((line) => ({ ...line, mediaId: '新的' })),
  }));
  expect(voiceOf({ ...video, heard: [one, two] }, changed).voice).toBe('changed');
});

test('不像、还没有比、模拟的、没有台词、没有视频，都用我们自己的配音，并写明为什么', () => {
  const { video, now } = made([5000, [1240, 2060], [2490, 4000]]);
  const heard = (index: number, changes: object) =>
    video.heard.map((line, at) => (at === index ? { ...line, ...changes } : line));
  const why = (changes: Partial<typeof video> | { heard: null }) =>
    voiceOf({ ...video, ...changes }, now).voice;
  expect(why({ heard: heard(1, { alike: 0.5 }) })).toBe('unmatched');
  expect(why({ heard: heard(1, { startMs: 100, endMs: 900 }) })).toBe('unmatched');
  expect(why({ heard: heard(0, { startMs: 2060 }) })).toBe('unmatched');
  // 后一句落在前一句中间，只是碰巧有一点像；差一点点是量不准。
  expect(why({ heard: heard(1, { startMs: 1600, endMs: 1900 }) })).toBe('unmatched');
  expect(why({ heard: heard(1, { startMs: 2000 }) })).toBe('video');
  // 只剩一部分的，整体再像也不能用，话会缺一截。
  expect(why({ heard: heard(1, { missedMs: 500 }) })).toBe('partial');
  expect(why({ heard: heard(1, { alike: 0.5, missedMs: 900 }) })).toBe('partial');
  expect(why({ heard: heard(1, { alike: 0.2, missedMs: 2000 }) })).toBe('unmatched');
  // 同一个人重新念的，碰巧有几处像：不说是没有说完。
  expect(why({ heard: heard(1, { alike: 0.5, missedMs: 900, foundAlike: 0.7 }) })).toBe(
    'unmatched',
  );
  expect(why({ heard: heard(1, { missedMs: 900, foundAlike: undefined }) })).toBe('unmatched');
  expect(why({ heard: heard(1, { missedMs: 400 }) })).toBe('video');
  expect(why({ problem: '文件找不到' })).toBe('unknown');
  expect(why({ heard: null })).toBe('checking');
  expect(why({ simulated: true })).toBe('files');
  expect(voiceOf(null, now).voice).toBe('files');
  // 都是画外音时没有嘴，不说口型。有一句不是，就照说。
  const away = now.map((shot) => ({
    ...shot,
    lines: shot.lines.map((line) => ({ ...line, offscreen: true })),
  }));
  const different = { ...video, heard: heard(1, { alike: 0.2 }) };
  expect(voiceOf(different, away).voice).toBe('files');
  expect(voiceOf(video, away).voice).toBe('video');
  const silent = made([5000]);
  expect(voiceOf(silent.video, silent.now).voice).toBe('files');
});

test('生成之后换过配音、加减过台词、换过先后，视频里的就不是现在的了', () => {
  const { video, now } = made([3000, [500, 2000]], [4000, [3800, 6000]]);
  const [first, second] = now as [(typeof now)[0], (typeof now)[0]];
  const changed = [
    [{ ...first, lines: [{ id: '1-1', mediaId: '新的录音', offscreen: false }] }, second],
    [{ ...first, lines: [{ id: '1-1', mediaId: null, offscreen: false }] }, second],
    [first, { ...second, lines: [] }],
    [
      first,
      { ...second, lines: [...second.lines, { id: '新的', mediaId: '新的', offscreen: false }] },
    ],
    [second, first],
    [first],
    [first, second, { id: '后来合进来的', durationMs: 2000, lines: [] }],
  ];
  for (const shots of changed) expect(voiceOf(video, shots).voice).toBe('changed');
  expect(voiceOf(video, now).voice).toBe('video');
});

test('合成一段的：台词的时间从自己那一截算起；一句话说过了换镜头的地方时，前后两截必须接着放', () => {
  const { video, now } = made([3000, [1200, 3400]], [4000, [4000, 6000]]);
  const { spoken } = voiceOf(video, now);
  expect(spoken.get('镜头1')).toEqual({ lines: [{ startMs: 1200, endMs: 3400 }], neededMs: 3000 });
  expect(spoken.get('镜头2')).toEqual({ lines: [{ startMs: 1000, endMs: 3000 }], neededMs: 3200 });
  // 第一个镜头改短了，也要放满，不然话说到一半就断了。
  const at = (durationMs: number) => {
    const shots = now.map((shot, index) => (index === 0 ? { ...shot, durationMs } : shot));
    const { voice, spoken: own } = voiceOf(video, shots);
    const timings = layOutShots(
      shots.map((shot) => ({
        ...{ durationMs: shot.durationMs, spoken: own.get(shot.id) },
        lines: shot.lines.map(() => ({ durationMs: 1000 })),
      })),
    );
    return { voice, ends: timings.map(({ endMs }) => endMs) };
  };
  expect(at(2000)).toEqual({ voice: 'video', ends: [3000, 7000] });
  // 改长了，中间会停在最后一帧，话接不上，只能用自己的配音。
  expect(at(4000).voice).toBe('recut');
  // 没有话跨过去时，改长改短都行；改短也不会切到话。
  const apart = made([3000, [500, 1500]], [4000, [4000, 6000]]);
  const shorter = apart.now.map((shot, index) =>
    index === 0 ? { ...shot, durationMs: 1000 } : shot,
  );
  expect(voiceOf(apart.video, shorter).spoken.get('镜头1')?.neededMs).toBe(1700);
  const longer = apart.now.map((shot) => ({ ...shot, durationMs: 9000 }));
  expect(voiceOf(apart.video, longer).voice).toBe('video');
});
