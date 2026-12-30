import { expect, test } from 'vitest';
import {
  applyCuts,
  DEFAULT_FINAL_SETTINGS,
  type EpisodeTimeline,
  type FinalSettings,
  finalCutChangesSchema,
  levelAt,
  planFinal,
  type TimelineShot,
  trimLimits,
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
              ...{ ownSoundId: `声音${index + 1}`, fromMs: 0, toMs: seconds * 1000 },
            },
      lines: lines.map(([start, end], at) => ({
        ...{ lineId: `${index + 1}-${at + 1}`, character: '阿栀', text: '你来了。' },
        ...{ startMs: from + start, endMs: from + end },
        speech: hasSpeech
          ? { jobId: '', mediaId: '', simulated: false, uploaded: true, expired: false }
          : null,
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
  expect(trimLimits(timeline.shots, 0)).toEqual({ headMs: 1200, tailMs: 1100, totalMs: 4500 });
  expect(trimLimits(timeline.shots, 1)).toEqual({ headMs: 1500, tailMs: 1500, totalMs: 1500 });
  const { shots } = applyCuts(timeline, [cut(1, 9000, 9000), cut(2, 1000, 1000)]);
  expect(shots[0]).toMatchObject({ endMs: 2700, lines: [{ startMs: 40, endMs: 2650 }] });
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

test('打开视频自己的声音；已经在放的不受影响', () => {
  const timeline = timelineOf({ seconds: 5 }, { seconds: 5, lines: [[300, 900]], voice: 'video' });
  const soundOf = (cuts: FinalSettings['shots']) =>
    applyCuts(timeline, cuts).shots.map(({ picture }) =>
      picture.kind === 'video' ? picture.soundId : null,
    );
  expect(soundOf([])).toEqual([null, '声音2']);
  expect(soundOf([cut(1, 0, 0, true), cut(2, 0, 0)])).toEqual(['声音1', '声音2']);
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
  expect(accepts({ shots: [{ ...shot, headMs: 150, tailMs: 0 }] })).toBe(false);
});
