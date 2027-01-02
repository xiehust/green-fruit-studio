import { expect, test } from 'vitest';
import { createRandom } from '../../../test/support/random.ts';
import {
  applyVoices,
  compareExports,
  DEFAULT_FINAL_SETTINGS,
  DEFAULT_MUSIC,
  DEFAULT_SONG,
  describeFinal,
  describeGaps,
  type EpisodeTimeline,
  type FinalSettings,
  finalCutChangesSchema,
  frameAt,
  gapsOf,
  type Music,
  msOfFrame,
  piecesOf,
  planFinal,
  planFrames,
  snapTrim,
  type TimelineShot,
  type Title,
  titleLevelAt,
  toExportPlan,
  toPackPlan,
  trimLimits,
} from '../src/index.ts';

interface Plan {
  seconds: number;
  /** 视频有多长，不写就和镜头一样长。 */
  videoSeconds?: number;
  /** 每句台词没有配音时估的长短。 */
  lines?: number[];
  isUploaded?: boolean;
}
/** 在别处做好的视频，一个镜头一个，台词都没有配音，镜头会为了“念完”延长。 */
function timelineOf(frameRate: 24 | undefined, ...plan: Plan[]): EpisodeTimeline {
  let startMs = 0;
  const shots = plan.map((one, index): TimelineShot => {
    const { seconds, videoSeconds = seconds, lines = [], isUploaded = true } = one;
    const from = startMs;
    const needed = lines.reduce((sum, ms) => sum + ms + 300, 0);
    const lengthMs = Math.max(seconds * 1000, needed);
    startMs += lengthMs;
    let next = from;
    return {
      ...{ shotId: `镜头${index + 1}`, number: index + 1, sceneId: '场', size: null, action: '' },
      ...{ voice: 'unmatched', hasExtraSound: false, state: 'selected', active: null },
      ...{ startMs: from, endMs: startMs, extendedMs: lengthMs - seconds * 1000, hasBed: true },
      picture: {
        ...{ kind: 'video', jobId: `任务${index + 1}`, mediaId: `视频${index + 1}` },
        ...{ selected: true, simulated: false, expired: false, soundId: null },
        ...{ ownSoundId: `声音${index + 1}`, ambience: lines.length > 0 ? null : 'clear' },
        ...{ fromMs: 0, toMs: Math.min(videoSeconds * 1000, lengthMs) },
        ...{ ownToMs: videoSeconds * 1000, videoMs: videoSeconds * 1000 },
        ...(isUploaded ? { isUploaded: true as const } : {}),
      },
      lines: lines.map((recordedMs, at) => {
        next += 300 + recordedMs;
        return {
          ...{ lineId: `${index + 1}-${at + 1}`, character: '歌手', text: `第 ${at + 1} 句词` },
          ...{ startMs: next - recordedMs, endMs: next, recordedMs, pauseMs: 300, speech: null },
          inVideo: { startMs: next - recordedMs - from, endMs: next - from },
        };
      }),
    };
  });
  return {
    ...{ episodeId: '集', workId: '作品', label: '第 1 集', aspectRatio: '16:9' },
    ...(frameRate ? { frameRate } : {}),
    ...{ durationMs: startMs, shots, beds: [] },
    scenes: [{ sceneId: '场', label: '场', location: '', startMs: 0, endMs: startMs }],
  };
}
const song: Music = { id: '歌', name: '雨停之前', mediaId: '歌的文件', durationMs: 60_000 };
const settings = (changes: Partial<FinalSettings> = {}): FinalSettings => ({
  ...DEFAULT_FINAL_SETTINGS,
  ...changes,
});
const asSong = (changes: object = {}) => ({
  ...DEFAULT_SONG,
  ...{ musicId: '歌' },
  ...changes,
});

test('歌是主声：照原来那么响，有人说话也不变小；镜头自己的声音、现场声和环境声都不放，单独打开的照放', () => {
  const timeline = timelineOf(24, { seconds: 4 }, { seconds: 4 });
  timeline.beds = [{ locationId: '地点', mediaId: '环境声', durationMs: 9000 }];
  timeline.scenes = timeline.scenes.map((scene) => ({ ...scene, locationId: '地点' }));
  const plan = planFinal(timeline, settings({ music: asSong() }), [song]);
  expect(plan.music).toMatchObject({ mediaId: '歌的文件', startMs: 0, endMs: 8000 });
  expect(new Set(plan.music?.levels.map(({ level }) => level))).toEqual(new Set([1]));
  expect(toExportPlan(plan).cues).toEqual([]);
  // 主人单独打开的那一个照放。
  const own = { shotId: '镜头2', jobId: '任务2', headMs: 0, tailMs: 0, ownSound: true };
  const opened = planFinal(timeline, settings({ music: asSong(), shots: [own] }), [song]);
  expect(toExportPlan(opened).cues.map(({ mediaId }) => mediaId)).toEqual(['声音2']);

  // 当背景音乐时和以前一样：视频自己的声音、环境声都放，结尾渐弱。
  const usual = { ...DEFAULT_MUSIC, musicId: '歌' };
  const before = planFinal(timeline, settings({ music: usual }), [song]);
  const layers = toExportPlan(before).cues.map(({ layer = 'own' }) => layer);
  expect(layers).toEqual(['own', 'own', expect.stringContaining('bed')]);
  expect(before.music?.levels[0]?.level).toBe(0.4);
  expect(before.music?.levels.at(-1)?.level).toBe(0);
});

test('从成片的第几秒才开始放；从歌的中间放起；放不到的不算', () => {
  const timeline = timelineOf(24, { seconds: 10 });
  const musicOf = (changes: object, durationMs = 60_000) =>
    planFinal(timeline, settings({ music: asSong(changes) }), [{ ...song, durationMs }]).music;
  expect(musicOf({ atMs: 2500, fromMs: 4000 })).toMatchObject({
    ...{ startMs: 2500, endMs: 10_000, fromMs: 4000 },
    levels: [
      { atMs: 2500, level: 1 },
      { atMs: 10_000, level: 1 },
    ],
  });
  // 歌只剩 3 秒。
  expect(musicOf({ atMs: 2500, fromMs: 4000 }, 7000)).toMatchObject({ endMs: 5500 });
  expect(musicOf({ atMs: 10_000 })).toBeNull();
});

test('唱的台词：不为它延长镜头，不挡着裁，字幕跟着歌走，能从上一个镜头唱到下一个，不算没有配音', () => {
  const timeline = timelineOf(24, { seconds: 3, lines: [6000] }, { seconds: 4, lines: [1000] });
  expect(timeline.durationMs).toBe(10_300);
  const lyrics = [
    { lineId: '1-1', startMs: 1500, endMs: 4200 },
    { lineId: '2-1', startMs: 5000, endMs: 6400 },
  ];
  const chosen = settings({ music: asSong(), lyrics });
  const plan = planFinal(timeline, chosen, [song]);
  expect(plan.timeline.shots).toMatchObject([
    { startMs: 0, endMs: 3000, extendedMs: 0, voice: 'files', lines: [{ sung: true }] },
    { startMs: 3000, endMs: 7000 },
  ]);
  expect(plan.captions.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [1500, 4200],
    [5000, 6400],
  ]);
  const voiced = applyVoices(timeline, chosen).shots;
  expect(trimLimits(voiced, 0)).toMatchObject({ headMs: 2500, tailMs: 2500 });
  expect(gapsOf(voiced, chosen)).toEqual([]);
  expect(describeFinal(chosen, timeline, [song])).toContainEqual({
    label: '唱的台词',
    value: '“第 1 句词” 0:01.5–0:04.2；“第 1 句词” 0:05–0:06.4',
  });

  // 歌的起点一动，字幕一起动；唱到外面去的收到里面，完全放不到的没有。
  const later = { ...chosen, music: asSong({ fromMs: 2000, atMs: 1000 }) };
  const moved = planFinal(timeline, later, [song]).captions;
  expect(moved.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [1000, 3200],
    [4000, 5400],
  ]);
  const past = { ...chosen, music: asSong({ fromMs: 4500 }) };
  expect(planFinal(timeline, past, [song]).captions).toHaveLength(1);

  // 不是歌的时候，照没有配音的台词算。
  const plain = { ...chosen, music: { ...DEFAULT_MUSIC, musicId: '歌' } };
  const made = timelineOf(24, { seconds: 3, lines: [6000], isUploaded: false }, { seconds: 4 });
  expect(planFinal(made, plain, [song]).timeline.durationMs).toBe(10_300);
});

test('唱的碰在一起时，后一句出来前一句就收起；和说的混在一个镜头里，只排说的', () => {
  const timeline = timelineOf(24, { seconds: 5, lines: [1000, 1200] });
  const lyrics = [{ lineId: '1-2', startMs: 400, endMs: 4000 }];
  const { captions, timeline: placed } = planFinal(
    timeline,
    settings({ music: asSong(), lyrics }),
    [song],
  );
  expect(placed.shots[0]?.lines).toMatchObject([
    { startMs: 300, endMs: 1300 },
    { startMs: 400, endMs: 4000, sung: true },
  ]);
  expect(captions.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [300, 400],
    [400, 4000],
  ]);
});

test('导入的视频有台词、没有配音：平常就放它自己的声音，只提醒时间是估的；有歌时不放；主人选过的照他的', () => {
  const timeline = timelineOf(undefined, { seconds: 4, lines: [1500] });
  const [shot] = applyVoices(timeline, settings()).shots;
  expect(shot).toMatchObject({ voice: 'chosen', picture: { soundId: '声音1' } });
  expect(gapsOf(shot ? [shot] : [], settings())).toMatchObject([
    { text: expect.stringContaining('台词几时说是估的'), isMinor: true },
  ]);
  const withSong = settings({ music: asSong() });
  expect(applyVoices(timeline, withSong).shots[0]?.picture).toMatchObject({ soundId: null });
  const voices = [{ jobId: '任务1', use: 'files' as const, lines: [] }];
  expect(applyVoices(timeline, settings({ voices })).shots[0]?.voice).not.toBe('chosen');
  // 生成的照旧，要主人听过。
  const made = timelineOf(undefined, { seconds: 4, lines: [1500], isUploaded: false });
  expect(applyVoices(made, settings()).shots[0]?.voice).toBe('unmatched');
});

test('结尾多放：用视频后面的，开头裁得多也补得上，最多到视频的结尾', () => {
  const timeline = timelineOf(24, { seconds: 3, videoSeconds: 6 }, { seconds: 2 });
  const limits = trimLimits(timeline.shots, 0);
  expect(limits).toEqual({ headMs: 5500, tailMs: 2500, totalMs: 2500, moreMs: 3000 });
  const cut = (headMs: number, tailMs: number) => {
    const shots = [{ shotId: '镜头1', jobId: '任务1', headMs, tailMs, ownSound: null }];
    return planFinal(timeline, settings({ shots }), []).timeline;
  };
  expect(cut(4000, -2000)).toMatchObject({
    durationMs: 3000,
    shots: [{ endMs: 1000, picture: { fromMs: 4000, toMs: 5000 } }, { startMs: 1000 }],
  });
  // 存下的太多时收紧，剩下的不少于半秒。
  expect(cut(9000, 0).shots[0]).toMatchObject({
    endMs: 500,
    picture: { fromMs: 5500, toMs: 6000 },
  });
  expect(cut(0, -9000).shots[0]).toMatchObject({ endMs: 6000, picture: { toMs: 6000 } });
});

test('随便裁几十个镜头：每个切点都在计划的那一帧上，不会越差越多', () => {
  const random = createRandom(11);
  const plan = Array.from({ length: 80 }, () => ({ seconds: (20 + random.int(40)) / 10 }));
  const timeline = timelineOf(24, ...plan.map((one) => ({ ...one, videoSeconds: 9 })));
  const wanted: number[] = [];
  const shots = timeline.shots.map((shot, index) => {
    const limits = trimLimits(timeline.shots, index);
    const frames = 13 + random.int(137);
    const head = 1 + random.int(39);
    wanted.push((wanted.at(-1) ?? 0) + frames);
    const fullMs = shot.endMs - shot.startMs;
    const headMs = msOfFrame(head, 24);
    const tailMs = fullMs - headMs - msOfFrame(frames, 24);
    const snapped = snapTrim({ headMs, tailMs }, limits, { fullMs, frameRate: 24 });
    return { shotId: shot.shotId, jobId: `任务${index + 1}`, ownSound: null, ...snapped };
  });
  const made = toExportPlan(planFinal(timeline, settings({ shots }), []));
  expect(piecesOf(made).map(({ endFrame }) => endFrame)).toEqual(wanted);
  expect(planFrames(made)).toBe(wanted.at(-1));
  // 裁掉的开头也正好在那一帧上。
  for (const [index, { picture }] of made.shots.entries()) {
    if (picture.kind !== 'video') throw new Error('没有视频');
    expect(picture.fromMs).toBe(msOfFrame(frameAt(shots[index]?.headMs ?? 0, 24), 24));
  }
});

test('对到最近的一帧：超过上限的收到里面；结尾没有裁的不动', () => {
  const limits = { headMs: 1000, tailMs: 900, totalMs: 4500, moreMs: 130 };
  const at = { fullMs: 5300, frameRate: 24 };
  expect(snapTrim({ headMs: 300, tailMs: 0 }, limits, at)).toEqual({ headMs: 292, tailMs: 0 });
  const long = snapTrim({ headMs: 2000, tailMs: 3000 }, limits, at);
  expect(long.headMs).toBe(1000);
  expect(long.tailMs).toBeLessThanOrEqual(900);
  const more = snapTrim({ headMs: 0, tailMs: -500 }, limits, at);
  expect(more.tailMs).toBeGreaterThanOrEqual(-130);
  expect(5300 - more.tailMs).toBe(msOfFrame(130, 24));
});

test('片名和名单：进计划，跨几个镜头时每一段都有；结尾之后的不要；两头渐变；变了说得出来', () => {
  const timeline = timelineOf(24, { seconds: 3 }, { seconds: 3 });
  const title = (changes: Partial<Title>): Title => ({
    ...{ id: crypto.randomUUID(), kind: 'title', text: '雨停之前', place: 'middle' },
    ...{ startMs: 1000, endMs: 4000 },
    ...changes,
  });
  const titles = [
    title({}),
    title({ kind: 'credits', text: ' 作曲：某某 \n\n出品：某某', startMs: 5000, endMs: 9000 }),
    title({ startMs: 7000, endMs: 8000 }),
    title({ text: ' \n ' }),
  ];
  const plan = toExportPlan(planFinal(timeline, settings({ titles }), []));
  expect(plan.titles).toMatchObject([
    { lines: ['雨停之前'], startMs: 1000, endMs: 4000 },
    { lines: ['作曲：某某', '出品：某某'], startMs: 5000, endMs: 6000 },
  ]);
  const frames = piecesOf(plan).map(({ titles: own }) =>
    own.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
  );
  expect(frames).toEqual([
    [[24, 72]],
    [
      [72, 96],
      [120, 144],
    ],
  ]);
  const span = { startMs: 1000, endMs: 4000 };
  expect([0, 1000, 1300, 2000, 3700, 4000].map((ms) => titleLevelAt(span, ms))).toEqual([
    0, 0, 0.5, 1, 0.5, 0,
  ]);
  const before = toExportPlan(planFinal(timeline, settings(), []));
  expect(compareExports(before, plan)).toEqual(['片名或片尾的字变了']);
  // 以前存下的没有写每秒几帧，那时都是 25。
  const { frameRate: _, ...old } = before;
  expect(compareExports(old, before)).toEqual(['每秒的帧数从 25 变成了 24']);
  // 素材包里不画在镜头上，写在说明里。
  const cut = { ...settings({ titles }), episodeId: '集', version: 1, saveId: '' };
  const pack = toPackPlan({ cut, timeline, musics: [] }, { work: '', candidates: {} });
  expect(pack.titles).toHaveLength(2);
});

test('接口只收写得对的：片名有字、够长；唱完在开口之后；以前存下的音乐照样认', () => {
  const accepts = (changes: object) =>
    finalCutChangesSchema.safeParse({ version: 1, saveId: crypto.randomUUID(), ...changes })
      .success;
  const title = {
    ...{ id: crypto.randomUUID(), kind: 'title', text: '雨停之前', place: 'left' },
    ...{ startMs: 0, endMs: 3000 },
  };
  expect(accepts({ titles: [title] })).toBe(true);
  expect(accepts({ titles: [title, title] })).toBe(false);
  expect(accepts({ titles: [{ ...title, text: ' \n ' }] })).toBe(false);
  expect(accepts({ titles: [{ ...title, text: '一\n'.repeat(9) }] })).toBe(false);
  expect(accepts({ titles: [{ ...title, text: '坏\u0000' }] })).toBe(false);
  expect(accepts({ titles: [{ ...title, endMs: 300 }] })).toBe(false);
  expect(accepts({ titles: [{ ...title, place: 'corner' }] })).toBe(false);
  const lyric = { lineId: crypto.randomUUID(), startMs: 1000, endMs: 2000 };
  expect(accepts({ lyrics: [lyric] })).toBe(true);
  expect(accepts({ lyrics: [{ ...lyric, endMs: 900 }] })).toBe(false);
  const music = { ...DEFAULT_MUSIC, musicId: crypto.randomUUID() };
  expect(accepts({ music })).toBe(true);
  expect(accepts({ music: { ...music, role: 'song', atMs: 1500 } })).toBe(true);
  expect(accepts({ music: { ...music, role: 'noise' } })).toBe(false);
});

test('歌没有放出来时说清楚：开始得比成片还晚的要处理，放到一半没有了的提一句；背景音乐不算没做完', () => {
  const timeline = timelineOf(24, { seconds: 4 }, { seconds: 4 });
  const say = (changes: object, { role }: { role?: 'song' } = { role: 'song' }) => {
    const music = role ? asSong(changes) : { ...DEFAULT_MUSIC, musicId: '歌', ...changes };
    const chosen = settings({ music });
    const plan = planFinal(timeline, chosen, [song]);
    return gapsOf([], chosen, plan).map(({ text, isMinor }) => [text, isMinor]);
  };
  expect(say({})).toEqual([]);
  expect(say({ atMs: 60_000 })).toEqual([
    [
      '歌没有放出来：要等成片放到 1:00 才开始，成片只有 0:08，镜头自己的声音也没有放，这时没有声音',
      false,
    ],
  ]);
  expect(say({ fromMs: 57_000 })).toEqual([
    ['歌放到 0:03 就没有了，成片到 0:08，镜头自己的声音也没有放，这时没有声音', true],
  ]);
  expect(say({ atMs: 60_000 }, {})).toEqual([[expect.stringContaining('音乐没有放出来'), true]]);
  expect(say({ fromMs: 57_000 }, {})).toEqual([]);
  const late = settings({ music: asSong({ atMs: 60_000 }) });
  expect(describeGaps([], late, planFinal(timeline, late, [song]))).not.toContain('镜头 ）');
});
