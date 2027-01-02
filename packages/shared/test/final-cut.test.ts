import { expect, test } from 'vitest';
import { createRandom } from '../../../test/support/random.ts';
import {
  ambienceOf,
  applyCuts,
  applyVoices,
  DEFAULT_FINAL_SETTINGS,
  describeGaps,
  type EpisodeTimeline,
  type FinalSettings,
  finalCutChangesSchema,
  gapsOf,
  isHeldBack,
  isQuiet,
  levelAt,
  planFinal,
  playSounds,
  type Revoiced,
  sharingVideo,
  suggestTimes,
  type TimelineShot,
  toExportPlan,
  trimLimits,
  type VoiceChoice,
} from '../src/index.ts';

interface Plan {
  seconds: number;
  /** 每句从镜头的第几毫秒说到第几毫秒。 */
  lines?: [number, number][];
  picture?: 'video' | 'still';
  voice?: TimelineShot['voice'];
  hasSpeech?: boolean;
  scene?: string;
}
function timelineOf(...plan: Plan[]): EpisodeTimeline {
  let startMs = 0;
  const shots = plan.map((one, index): TimelineShot => {
    const { seconds, lines = [], picture = 'video', voice = 'files', hasSpeech = true } = one;
    const from = startMs;
    startMs += seconds * 1000;
    const id = `镜头${index + 1}`;
    return {
      ...{ shotId: id, number: index + 1, sceneId: one.scene ?? '场', size: null, action: '' },
      ...{
        voice,
        hasExtraSound: false,
        extendedMs: 0,
        state: 'selected',
        active: null,
        startMs: from,
        endMs: startMs,
      },
      picture:
        picture === 'still'
          ? { kind: 'still', imageId: '图', location: '站台' }
          : {
              ...{ kind: 'video', jobId: `任务${index + 1}`, mediaId: `视频${index + 1}` },
              ...{ selected: true, simulated: false, expired: false },
              soundId: voice === 'video' ? `声音${index + 1}` : null,
              ...{
                ownSoundId: `声音${index + 1}`,
                ambience: null,
                fromMs: 0,
                toMs: seconds * 1000,
              },
              ...{ ownToMs: seconds * 1000, videoMs: seconds * 1000 },
            },
      lines: lines.map(([start, end], at) => ({
        ...{ lineId: `${index + 1}-${at + 1}`, character: '阿栀', text: '你来了。' },
        ...{ startMs: from + start, endMs: from + end },
        speech: hasSpeech
          ? { jobId: '', mediaId: '', simulated: false, uploaded: true, expired: false }
          : null,
        ...{ recordedMs: end - start, pauseMs: 300, inVideo: null },
      })),
    };
  });
  const scenes = [...new Set(shots.map(({ sceneId }) => sceneId))].map((sceneId) => {
    const own = shots.filter((shot) => shot.sceneId === sceneId);
    return {
      ...{ sceneId, label: sceneId, location: '' },
      ...{ startMs: own[0]?.startMs ?? 0, endMs: own.at(-1)?.endMs ?? 0 },
    };
  });
  return {
    ...{ episodeId: '集', workId: '作品', label: '第 1 集', aspectRatio: '9:16' },
    ...{ durationMs: startMs, scenes, shots },
  };
}
const cut = (number: number, headMs: number, tailMs: number, ownSound = false) => ({
  ...{ shotId: `镜头${number}`, jobId: `任务${number}`, headMs, tailMs, ownSound },
});
const settings = (changes: Partial<FinalSettings> = {}): FinalSettings => ({
  ...DEFAULT_FINAL_SETTINGS,
  ...changes,
});

test('裁掉开头：画面和台词一起往前移；后面的镜头和场都跟着', () => {
  const timeline = timelineOf(
    { seconds: 5, lines: [[1240, 3800]] },
    { seconds: 4, scene: '第二场' },
  );
  const { shots, scenes, durationMs } = applyCuts(timeline, [cut(1, 1000, 900), cut(2, 500, 0)]);
  expect(shots).toMatchObject([
    {
      ...{ startMs: 0, endMs: 3100, lines: [{ startMs: 240, endMs: 2800 }] },
      picture: { fromMs: 1000, toMs: 4100 },
    },
    { startMs: 3100, endMs: 6600, picture: { fromMs: 500, toMs: 4000 } },
  ]);
  expect(scenes).toMatchObject([
    { startMs: 0, endMs: 3100 },
    { startMs: 3100, endMs: 6600 },
  ]);
  expect(durationMs).toBe(6600);
});

test('不能裁到台词；没有台词的至少留半秒；存下的太多时照上限收紧', () => {
  const timeline = timelineOf({ seconds: 5, lines: [[1240, 3850]] }, { seconds: 2 });
  const most = { moreMs: 0 };
  expect(trimLimits(timeline.shots, 0)).toEqual({
    ...{ headMs: 1240, tailMs: 1150, totalMs: 4500 },
    ...most,
  });
  expect(trimLimits(timeline.shots, 1)).toEqual({
    ...{ headMs: 1500, tailMs: 1500, totalMs: 1500 },
    ...most,
  });
  const { shots } = applyCuts(timeline, [cut(1, 9000, 9000), cut(2, 1000, 1000)]);
  expect(shots[0]).toMatchObject({ endMs: 2610, lines: [{ startMs: 0, endMs: 2610 }] });
  expect((shots[1]?.endMs ?? 0) - (shots[1]?.startMs ?? 0)).toBe(500);
});

test('一句话说到了下一个镜头里：两边挨着的地方都不能裁', () => {
  const timeline = timelineOf({ seconds: 3, lines: [[1200, 3400]] }, { seconds: 4 });
  expect(trimLimits(timeline.shots, 0)).toMatchObject({ headMs: 1200, tailMs: 0 });
  expect(trimLimits(timeline.shots, 1)).toMatchObject({ headMs: 0, tailMs: 3500 });
});

test('裁切只用在当时的候选上；没有视频的镜头不裁', () => {
  const timeline = timelineOf({ seconds: 5 }, { seconds: 5, picture: 'still' });
  const other = { ...cut(1, 1000, 0), jobId: '别的候选' };
  expect(applyCuts(timeline, [other, cut(2, 1000, 0)])).toEqual(timeline);
});

test('没有台词的镜头：听过没有人说话的平常就放，压低一些；关掉、调成 0 都不放；像有人说话的要主人打开', () => {
  const timeline = timelineOf({ seconds: 5 }, { seconds: 5 }, { seconds: 5 }, { seconds: 5 });
  const kinds = ['clear', 'talking', 'silent', 'checking'] as const;
  const shots = timeline.shots.map((shot, index): TimelineShot => {
    const { picture } = shot;
    const ambience = kinds[index] ?? null;
    return picture.kind === 'video' ? { ...shot, picture: { ...picture, ambience } } : shot;
  });
  const soundOf = (changes: Partial<FinalSettings>) =>
    planFinal({ ...timeline, shots }, settings(changes), []).timeline.shots.map(({ picture }) =>
      picture.kind === 'video' ? [picture.soundId, picture.soundLevel] : null,
    );
  const none = [null, undefined];
  expect(soundOf({})).toEqual([['声音1', 0.6], none, none, none]);
  expect(soundOf({ ownSoundVolume: 100 })[0]).toEqual(['声音1', undefined]);
  expect(soundOf({ ownSoundVolume: 0 })[0]).toEqual(none);
  expect(soundOf({ shots: [cut(1, 0, 0, false)] })[0]).toEqual(none);
  // 只裁过、没有选过声音的，照平常的放。
  expect(soundOf({ shots: [{ ...cut(1, 1000, 0), ownSound: null }] })[0]).toEqual(['声音1', 0.6]);
  expect(soundOf({ shots: [cut(2, 0, 0, true)] })[1]).toEqual(['声音2', 0.6]);

  const gaps = (cuts: FinalSettings['shots']) =>
    gapsOf(shots, settings({ shots: cuts })).filter(({ text }) => text.includes('没有台词'));
  expect(gaps([]).map(({ shots: own, isMinor }) => [own[0]?.number, isMinor])).toEqual([
    [2, false],
    [3, false],
    [4, true],
  ]);
  // 主人听过、选过不放的，不再问他，但是仍然写明没有声音。
  expect(gaps([cut(2, 0, 0, false)]).map(({ shots: own }) => own.map((one) => one.number))).toEqual(
    [[2, 3], [4]],
  );
});

test('没有放出来的声音一下都放出来，裁过的还是那样裁；哪些镜头没有声音写得出编号', () => {
  const timeline = timelineOf({ seconds: 5 }, { seconds: 5 }, { seconds: 5 }, { seconds: 5 });
  const kinds = ['talking', 'talking', 'clear', 'silent'] as const;
  const shots = timeline.shots.map((shot, index): TimelineShot => {
    const { picture } = shot;
    const ambience = kinds[index] ?? null;
    return picture.kind === 'video' ? { ...shot, picture: { ...picture, ambience } } : shot;
  });
  const before = settings({
    shots: [
      { ...cut(1, 1000, 0), ownSound: null },
      { ...cut(3, 0, 500), ownSound: null },
    ],
  });
  const held = shots.filter((shot) => isHeldBack(shot, before));
  expect(held.map(({ number }) => number)).toEqual([1, 2]);
  expect(describeGaps(shots, before)).toBe(
    '2 个没有台词的镜头，视频里像是有人在说话，没有放它的声音（镜头 1、2）；1 个没有台词的镜头没有声音（镜头 4）',
  );
  const after = settings({ shots: playSounds(before.shots, held) });
  expect(after.shots).toHaveLength(3);
  expect(after.shots.find(({ shotId }) => shotId === shots[0]?.shotId)).toMatchObject({
    ...{ headMs: 1000, ownSound: true },
  });
  const played = planFinal({ ...timeline, shots }, after, []).timeline.shots;
  expect(played.map((shot) => isQuiet(shot))).toEqual([false, false, false, true]);
  expect(describeGaps(shots, after)).toBe('1 个没有台词的镜头没有声音（镜头 4）');
  // 都调成 0 时，每个都没有声音；有音乐时只是告诉一声。
  const mute = gapsOf(shots, { ...after, ownSoundVolume: 0 });
  expect(mute.map(({ shots: own, isMinor }) => [own.length, isMinor])).toEqual([[4, false]]);
  const music = { musicId: '音乐', fromMs: 0, volume: 50, ducks: true, fadesOut: true };
  expect(gapsOf(shots, { ...after, music })[0]).toMatchObject({ isMinor: true });
});

test('写明要他吼叫、喘气、哭笑的，更像说话才算；说的是别的声音的不变', () => {
  const heard = { hasSound: true, isSilent: false, talkMs: 700, problem: '' };
  for (const sound of ['a furious roar', 'She screams and sobs.', 'heavy breathing', 'he laughs'])
    expect(ambienceOf(heard, ['', sound])).toBe('clear');
  for (const sound of ['', 'wind and crystal chimes', 'cloth pants rustling', 'fast footsteps'])
    expect(ambienceOf(heard, [sound])).toBe('talking');
  expect(ambienceOf({ ...heard, talkMs: 1200 }, ['a furious roar'])).toBe('talking');
});

test('打开视频自己的声音；已经在放的不受影响', () => {
  const timeline = timelineOf({ seconds: 5 }, { seconds: 5, lines: [[300, 900]], voice: 'video' });
  const soundOf = (cuts: FinalSettings['shots']) =>
    applyCuts(timeline, cuts).shots.map(({ picture }) =>
      picture.kind === 'video' ? picture.soundId : null,
    );
  expect(soundOf([])).toEqual([null, '声音2']);
  expect(soundOf([cut(1, 0, 0, true), cut(2, 0, 0)])).toEqual(['声音1', '声音2']);
});

/** 两个镜头合成一段：第二个从视频的第 4 秒开始。每一句估在哪里也写上。 */
function shared(...inVideo: [number, number][]): EpisodeTimeline {
  const timeline = timelineOf(
    { seconds: 4, lines: [[300, 3800]], voice: 'unmatched' },
    { seconds: 4, lines: [[300, 2100]], voice: 'unmatched' },
    { seconds: 2, scene: '下一场' },
  );
  let at = 0;
  return {
    ...timeline,
    shots: timeline.shots.map((shot, index) => ({
      ...shot,
      picture:
        shot.picture.kind === 'video' && index < 2
          ? {
              ...{ ...shot.picture, jobId: '任务', mediaId: '视频', ownSoundId: '声音' },
              ...{ fromMs: index * 4000, toMs: (index + 1) * 4000 },
              ...{ ownToMs: (index + 1) * 4000, videoMs: 8000 },
            }
          : shot.picture,
      lines: shot.lines.map((line) => {
        const [startMs = 0, endMs = 0] = inVideo[at++] ?? [];
        return { ...line, inVideo: { startMs, endMs } };
      }),
    })),
  };
}
const words = '你来了。';
const chosen = (...times: [number, number][]): VoiceChoice => ({
  ...{ jobId: '任务', use: 'video' },
  lines: times.map(([startMs, endMs], index) => ({
    ...{ lineId: `${index + 1}-1`, text: words, startMs, endMs },
  })),
});

test('主人选了只放视频自己的声音：同一个视频的镜头一起换，台词照他写的时间，后面的镜头跟着移', () => {
  const timeline = shared([320, 3600], [4500, 7950]);
  expect(suggestTimes(sharingVideo(timeline.shots, '任务'))).toEqual(
    chosen([320, 3600], [4500, 7950]).lines,
  );
  const plan = planFinal(
    timeline,
    settings({ voices: [chosen([320, 3600], [4500, 7950])], shots: [cut(3, 500, 0)] }),
    [],
  );
  expect(plan.timeline.shots).toMatchObject([
    {
      ...{ voice: 'chosen', startMs: 0, endMs: 4000 },
      ...{ picture: { soundId: '声音' }, lines: [{ startMs: 320, endMs: 3600 }] },
    },
    {
      // 说到视频快结束才说完，停在最后一帧，留出说完之后的空隙。
      ...{ voice: 'chosen', startMs: 4000, endMs: 8200, extendedMs: 200 },
      ...{ picture: { soundId: '声音', toMs: 8000 }, lines: [{ startMs: 4500, endMs: 7950 }] },
    },
    { voice: 'files', startMs: 8200, endMs: 9700 },
  ]);
  expect(plan.timeline.scenes).toMatchObject([{ endMs: 8200 }, { startMs: 8200, endMs: 9700 }]);
  expect(plan.captions.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [320, 3600],
    [4500, 7950],
  ]);
  // 录音没有了也不要紧，放的是视频里的；是重新说的，导出之前提醒听一遍，不拦着。
  const gapsWith = (voice: TimelineShot['voice']) =>
    gapsOf(
      timelineOf({ seconds: 5, lines: [[300, 900]], voice, hasSpeech: false }).shots,
      settings(),
    );
  expect(gapsWith('chosen')).toEqual([]);
  expect(gapsWith('respoken')).toMatchObject([
    { text: '1 个镜头的台词是视频里重新说的，导出之前听一遍', isMinor: true },
  ]);
  expect(gapsWith('files')).toMatchObject([{ text: expect.stringContaining('还没有配音') }]);
  // 配音不再另外放。
  expect(toExportPlan(plan).cues.map(({ mediaId }) => mediaId)).toEqual(['声音']);
});

test('照标准音重说的：核对过的自动放，现场声不再叠；有问题的听过才放，重新说了一条要另外听；随时换得回去', () => {
  const lines = chosen([500, 3700], [4400, 7800]).lines;
  const withRevoice = (changes: Partial<Revoiced> = {}): EpisodeTimeline => {
    const timeline = shared([320, 3600], [4500, 7950]);
    const revoiced: Revoiced = {
      ...{ soundId: '重说', lines, verdict: 'ok', problems: [], details: [] },
    };
    return {
      ...timeline,
      shots: timeline.shots.map((shot, index) =>
        shot.picture.kind === 'video' && index < 2
          ? {
              ...shot,
              picture: {
                ...{ ...shot.picture, fieldId: '现场声', canAddField: true as const },
                revoiced: { ...revoiced, ...changes },
              },
            }
          : shot,
      ),
    };
  };
  const plan = (voices: VoiceChoice[] = [], timeline = withRevoice()) =>
    planFinal(timeline, settings({ voices }), []);
  const automatic = plan();
  expect(automatic.timeline.shots.map(({ voice }) => voice)).toEqual([
    'revoiced',
    'revoiced',
    'files',
  ]);
  expect(automatic.timeline.shots[0]).toMatchObject({
    ...{ picture: { soundId: '重说' }, lines: [{ startMs: 500, endMs: 3700 }] },
  });
  expect(automatic.captions[1]).toMatchObject({ startMs: 4400, endMs: 7800 });
  // 台词和现场声都在里面，配音和另外补的都不再放。
  expect(toExportPlan(automatic).cues.map(({ mediaId }) => mediaId)).toEqual(['重说']);
  expect(gapsOf(applyVoices(withRevoice(), settings()).shots.slice(0, 2), settings())).toEqual([]);

  const files: VoiceChoice = { jobId: '任务', use: 'files', lines: [] };
  expect(
    gapsOf(
      applyVoices(withRevoice(), settings({ voices: [files] })).shots,
      settings({ voices: [files] }),
    ),
  ).toContainEqual(
    expect.objectContaining({
      ...{ text: '2 个镜头照角色的声音重说好了，放的是你选的别的声音', isMinor: true },
      opensShot: true,
    }),
  );
  expect(plan([files]).timeline.shots[0]).toMatchObject({ picture: { soundId: null } });
  const own = plan([chosen([320, 3600], [4500, 7950])]).timeline.shots[0];
  expect(own).toMatchObject({ voice: 'chosen', picture: { soundId: '声音', fieldId: '现场声' } });

  for (const verdict of ['bad', 'unchecked'] as const) {
    const doubtful = withRevoice({ verdict });
    const { shots } = applyVoices(doubtful, settings());
    expect(shots[0]?.voice).toBe('unmatched');
    expect(gapsOf(shots, settings()).map(({ text }) => text)).toContain(
      '2 个镜头照角色的声音重说过，核对没有过或者没有核对，先不放，请听一遍',
    );
    const heard: VoiceChoice = { jobId: '任务', use: 'revoiced', soundId: '重说', lines: [] };
    expect(applyVoices(doubtful, settings({ voices: [heard] })).shots[0]?.voice).toBe('revoiced');
    // 听的是以前那一条，不算听过现在的。
    const stale = settings({ voices: [{ ...heard, soundId: '以前的' }] });
    expect(applyVoices(doubtful, stale).shots[0]?.voice).toBe('unmatched');
  }
  // 台词改过，说的就不是它了。
  const edited = withRevoice({ lines: lines.map((line) => ({ ...line, text: '别的话' })) });
  expect(applyVoices(edited, settings()).shots[0]?.voice).toBe('unmatched');
  const old = applyVoices(withRevoice({ isOld: true }), settings()).shots.slice(0, 2);
  expect(gapsOf(old, settings())).toMatchObject([
    { text: '2 个镜头的台词照的是以前的标准音', isMinor: true },
  ]);
});

test('认出来了又不想用：换回我们的录音，照台词的长短和停顿排', () => {
  const timeline = timelineOf({ seconds: 3, lines: [[1200, 2800]], voice: 'video' });
  const [first] = timeline.shots as [TimelineShot];
  const slow = { ...first, lines: first.lines.map((line) => ({ ...line, pauseMs: 2000 })) };
  const voices: VoiceChoice[] = [{ jobId: '任务1', use: 'files', lines: [] }];
  expect(applyVoices({ ...timeline, shots: [slow] }, settings({ voices }))).toMatchObject({
    durationMs: 3800,
    shots: [
      {
        ...{ voice: 'files', endMs: 3800, extendedMs: 800, picture: { soundId: null } },
        lines: [{ startMs: 2000, endMs: 3600 }],
      },
    ],
  });
});

test('台词改过、加减过，换了候选，或者视频没有声音：选过的都不用，照自动的来，并且写明', () => {
  const timeline = shared([320, 3600], [4500, 6000]);
  const good = chosen([320, 3600], [4500, 6000]);
  const unused = (voices: VoiceChoice[], from = timeline) => {
    const { shots } = applyVoices(from, settings({ voices }));
    expect(shots).toEqual(from.shots);
    return gapsOf(shots, settings({ voices })).filter(({ text }) => text.includes('没有用上'));
  };
  expect(unused([{ ...good, jobId: '别的候选' }])).toEqual([]);
  const rewritten = good.lines.map((line, index) =>
    index === 0 ? { ...line, text: '走。' } : line,
  );
  expect(unused([{ ...good, lines: rewritten }])[0]?.shots.map(({ number }) => number)).toEqual([
    1, 2,
  ]);
  expect(unused([{ ...good, lines: good.lines.slice(1) }])).toHaveLength(1);
  // 直接调用接口写了超过视频的时间。
  expect(unused([chosen([320, 3600], [4500, 3_600_000])])).toHaveLength(1);
  const mute = {
    ...timeline,
    shots: timeline.shots.map((shot) => ({
      ...shot,
      picture: shot.picture.kind === 'video' ? { ...shot.picture, ownSoundId: null } : shot.picture,
    })),
  };
  expect(unused([good], mute)).toHaveLength(1);
  // 一句话说过了换镜头的地方，前一个镜头又改长了，接不上。
  const longer = {
    ...timeline,
    shots: timeline.shots.map((shot, index) =>
      index === 0 ? { ...shot, endMs: 5000 } : { ...shot, startMs: shot.startMs + 1000 },
    ),
  };
  expect(unused([chosen([320, 4200], [4500, 6000])], longer)).toHaveLength(1);
});

test('估出来的时间乱了、超过视频，也理成能用的：先后不乱，每句都留得下', () => {
  for (const places of [
    [
      [5000, 9000],
      [100, 200],
    ],
    [
      [9000, 12_000],
      [9000, 12_000],
    ],
  ] as [number, number][][]) {
    const lines = suggestTimes(sharingVideo(shared(...places).shots, '任务'));
    expect(lines.at(-1)?.endMs).toBeLessThanOrEqual(8000);
    for (const [index, { startMs, endMs }] of lines.entries()) {
      expect(endMs - startMs).toBeGreaterThanOrEqual(100);
      expect(startMs).toBeGreaterThanOrEqual(lines[index - 1]?.endMs ?? 0);
    }
  }
});

test('随便怎么选：镜头首尾相接，每一截画面都在自己的那一段里，没有选的镜头长短不变', () => {
  const random = createRandom(5);
  for (let round = 0; round < 200; round += 1) {
    const at = () => Math.round(random.next() * 7000);
    const times = Array.from({ length: 2 }, () => [at(), at()] as [number, number]);
    const timeline = shared(...times);
    const lines = suggestTimes(sharingVideo(timeline.shots, '任务'));
    const use = random.chance(0.8) ? ('video' as const) : ('files' as const);
    const { shots, durationMs } = applyVoices(
      timeline,
      settings({ voices: [{ jobId: '任务', use, lines }] }),
    );
    let end = 0;
    for (const { startMs, endMs, picture } of shots) {
      expect(startMs).toBe(end);
      end = endMs;
      if (picture.kind !== 'video') continue;
      expect(picture.toMs).toBeLessThanOrEqual(picture.ownToMs);
      expect(picture.toMs - picture.fromMs).toBeLessThanOrEqual(endMs - startMs);
    }
    expect(durationMs).toBe(end);
    expect((shots[2]?.endMs ?? 0) - (shots[2]?.startMs ?? 0)).toBe(2000);
  }
});

const musics = [{ id: '音乐', name: '雨夜', mediaId: '音乐文件', durationMs: 60_000 }];
const music = { musicId: '音乐', fromMs: 5000, volume: 40, ducks: true, fadesOut: true };

test('音乐：说话时变小，两句挨得近时不回来，结尾渐弱', () => {
  const timeline = timelineOf({
    seconds: 20,
    lines: [
      [4000, 5000],
      [6000, 7000],
      [12_000, 13_000],
    ],
  });
  const plan = planFinal(timeline, settings({ music }), musics).music;
  expect(plan).toMatchObject({ mediaId: '音乐文件', fromMs: 5000, startMs: 0, endMs: 20_000 });
  const at = (ms: number) => levelAt(plan?.levels ?? [], ms);
  expect([0, 3700, 4000, 5500, 7000, 9000, 12_500, 15_000].map(at)).toEqual([
    0.4, 0.4, 0.1, 0.1, 0.1, 0.4, 0.1, 0.4,
  ]);
  expect(at(18_500)).toBeCloseTo(0.2);
  expect(at(20_000)).toBe(0);
  const steady = settings({ music: { ...music, ducks: false, fadesOut: false } });
  const flat = planFinal(timeline, steady, musics).music?.levels ?? [];
  expect(flat.every(({ level }) => level === 0.4)).toBe(true);
});

test('音乐不够长时放完为止，在那里渐弱；没有声音的台词不用让；音乐删掉了、起点超过结尾就不放', () => {
  const timeline = timelineOf({ seconds: 90, lines: [[4000, 5000]], hasSpeech: false });
  const plan = planFinal(timeline, settings({ music }), musics).music;
  expect(plan?.endMs).toBe(55_000);
  expect(levelAt(plan?.levels ?? [], 4500)).toBe(0.4);
  expect(levelAt(plan?.levels ?? [], 55_000)).toBe(0);
  expect(planFinal(timeline, settings({ music }), []).music).toBeNull();
  const late = settings({ music: { ...music, fromMs: 60_000 } });
  expect(planFinal(timeline, late, musics).music).toBeNull();
});

test('渐入渐出；很短的一集不会重叠；没有打开时一直是亮的', () => {
  const at = (seconds: number, changes: Partial<FinalSettings>, ...times: number[]) => {
    const { brightness } = planFinal(timelineOf({ seconds }), settings(changes), []);
    return times.map((ms) => levelAt(brightness, ms));
  };
  const both = { fadesIn: true, fadesOut: true };
  expect(at(10, both, 0, 500, 1000, 9000, 9500, 10_000)).toEqual([0, 0.5, 1, 1, 0.5, 0]);
  expect(at(10, { fadesOut: true }, 0, 5000, 10_000)).toEqual([1, 1, 0]);
  expect(at(1, both, 0, 250, 500, 750, 1000)).toEqual([0, 0.5, 1, 0.5, 0]);
  expect(at(10, {}, 0, 10_000)).toEqual([1, 1]);
});

test('字幕跟着裁过的时间走；太长的分成几条，首尾相接；关掉就没有', () => {
  const timeline = timelineOf({ seconds: 8, lines: [[1000, 7000]] });
  const [shot] = timeline.shots;
  const [line] = shot?.lines ?? [];
  if (line) line.text = '你听我说，这件事不是你想的那样。那天晚上我确实在车站，可是我没有看见他。';
  const own = settings({ shots: [cut(1, 500, 0)] });
  const { captions } = planFinal(timeline, own, []);
  expect(captions.length).toBeGreaterThan(1);
  expect([captions[0]?.startMs, captions.at(-1)?.endMs]).toEqual([500, 6500]);
  for (const [index, { endMs }] of captions.slice(0, -1).entries()) {
    expect(captions[index + 1]?.startMs).toBe(endMs);
  }
  const hidden = { ...own, captions: { ...own.captions, shown: false } };
  expect(planFinal(timeline, hidden, []).captions).toEqual([]);
});

test('一个镜头都没有的一集，也算得出来', () => {
  const empty = timelineOf();
  const all = settings({ music, fadesIn: true, fadesOut: true });
  expect(planFinal(empty, all, musics)).toMatchObject({
    music: null,
    captions: [],
    brightness: [],
  });
});

test('改设置的输入：不认识的字段、超出范围的都不收', () => {
  const base = { version: 1, saveId: crypto.randomUUID() };
  const accepts = (changes: object) =>
    finalCutChangesSchema.safeParse({ ...base, ...changes }).success;
  expect(accepts({ fadesIn: true })).toBe(true);
  expect(accepts({})).toBe(false);
  expect(accepts({ music: null })).toBe(true);
  const chosen = { ...music, musicId: crypto.randomUUID() };
  expect(accepts({ music: chosen })).toBe(true);
  expect(accepts({ music: { ...chosen, volume: 101 } })).toBe(false);
  expect(accepts({ zoom: 2 })).toBe(false);
  const shot = { ...{ shotId: crypto.randomUUID(), jobId: crypto.randomUUID() }, ownSound: false };
  expect(accepts({ shots: [{ ...shot, headMs: 100, tailMs: 0 }] })).toBe(true);
  // 能停在任何一毫秒，结尾还能多放。
  expect(accepts({ shots: [{ ...shot, headMs: 292, tailMs: -308 }] })).toBe(true);
  expect(accepts({ shots: [{ ...shot, headMs: -40, tailMs: 0 }] })).toBe(false);
  expect(accepts({ shots: [{ ...shot, headMs: 41.7, tailMs: 0 }] })).toBe(false);
  // 每一句先开口再说完，后一句在前一句说完之后。
  const lines = (...times: [number, number][]) => [
    {
      ...{ jobId: crypto.randomUUID(), use: 'video' },
      lines: times.map(([startMs, endMs]) => ({
        ...{ lineId: crypto.randomUUID(), text: words, startMs, endMs },
      })),
    },
  ];
  expect(accepts({ voices: lines([320, 4810], [6050, 7870]) })).toBe(true);
  expect(accepts({ voices: lines([320, 4810], [4800, 7870]) })).toBe(false);
  expect(accepts({ voices: lines([4810, 320]) })).toBe(false);
  expect(accepts({ voices: lines([320, 330]) })).toBe(false);
});
