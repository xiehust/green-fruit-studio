import { expect, test } from 'vitest';
import {
  clipsOf,
  cuesOf,
  type TimelineLine,
  type TimelinePicture,
  type TimelineShot,
} from '../src/index.ts';

const video = (fromMs: number, toMs: number, soundId: string | null): TimelinePicture => ({
  kind: 'video',
  jobId: '任务',
  mediaId: '视频',
  selected: true,
  simulated: false,
  expired: false,
  soundId,
  ownSoundId: soundId,
  ambience: null,
  fromMs,
  toMs,
  ownToMs: toMs,
  videoMs: toMs,
});
const line = (lineId: string, startMs: number, endMs: number, hasSpeech = true): TimelineLine => ({
  lineId,
  character: '阿栀',
  text: '你来了。',
  startMs,
  endMs,
  speech: hasSpeech
    ? { jobId: '', mediaId: `${lineId}的配音`, simulated: false, uploaded: true, expired: false }
    : null,
  recordedMs: endMs - startMs,
  pauseMs: 300,
  inVideo: null,
});
const shot = (
  shotId: string,
  startMs: number,
  endMs: number,
  picture: TimelinePicture,
  ...lines: TimelineLine[]
): TimelineShot => ({
  ...{ shotId, number: 1, sceneId: '场', size: null, action: '', picture, lines },
  ...{
    voice: picture.kind === 'video' && picture.soundId ? 'video' : 'files',
    hasExtraSound: false,
    extendedMs: 0,
    state: 'none',
    active: null,
    startMs,
    endMs,
  },
});
const cues = (...shots: TimelineShot[]) =>
  cuesOf(shots, clipsOf(shots)).map(({ mediaId, startMs, endMs, offsetMs, lengthMs, lineIds }) => [
    ...[mediaId, startMs, endMs, offsetMs, lengthMs],
    lineIds.join(),
  ]);

test('用我们自己的配音：每句各放各的，没有配音的不放', () => {
  const own = [line('一', 300, 1300), line('二', 1600, 2600, false)];
  expect(cues(shot('甲', 0, 5000, video(0, 5000, null), ...own))).toEqual([
    ['一的配音', 300, 1300, 0, null, '一'],
  ]);
});

test('用视频自己的声音：只放视频那一截，配音不再放，不会念两遍', () => {
  const own = [line('一', 1240, 2060), line('二', 2490, 3800)];
  const spoken = shot('甲', 1000, 6000, video(2000, 7000, '声音'), ...own);
  expect(cues(spoken)).toEqual([['声音', 1000, 6000, 2000, 5000, '一,二']]);
  // 视频的声音读不到时，改放这几句。
  const [cue] = cuesOf([spoken], clipsOf([spoken]));
  expect(cue?.instead.map(({ mediaId, startMs }) => [mediaId, startMs])).toEqual([
    ['一的配音', 1240],
    ['二的配音', 2490],
  ]);
  // 视频比镜头短，停在最后一帧时没有声音。
  expect(cues(shot('甲', 0, 6000, video(0, 5000, '声音')))).toEqual([
    ['声音', 0, 5000, 0, 5000, ''],
  ]);
});

test('接着放的几个镜头，声音是连着的一段；中间断开的各放各的', () => {
  const joined = [
    shot('甲', 0, 3000, video(0, 3000, '声音'), line('一', 1200, 3400)),
    shot('乙', 3000, 7000, video(3000, 7000, '声音'), line('二', 4000, 6000)),
  ];
  expect(cues(...joined)).toEqual([['声音', 0, 7000, 0, 7000, '一,二']]);
  const apart = [
    shot('甲', 0, 2000, video(0, 2000, '声音')),
    shot('乙', 2000, 6000, video(3000, 7000, '声音')),
  ];
  expect(cues(...apart)).toEqual([
    ['声音', 0, 2000, 0, 2000, ''],
    ['声音', 2000, 6000, 3000, 4000, ''],
  ]);
});

test('打开了视频自己的环境声：配音照样放', () => {
  const own = shot('甲', 0, 5000, video(0, 5000, '声音'), line('一', 300, 1300));
  expect(cues({ ...own, voice: 'unmatched' })).toEqual([
    ['声音', 0, 5000, 0, 5000, ''],
    ['一的配音', 300, 1300, 0, null, '一'],
  ]);
});

test('接着放的几个镜头，有一个关掉了视频自己的声音：别的照放，关掉的那一截不放', () => {
  const part = (fromMs: number, soundId: string | null, soundLevel?: number): TimelinePicture => ({
    ...(video(fromMs, fromMs + 1000, soundId) as Extract<TimelinePicture, { kind: 'video' }>),
    ...(soundLevel === undefined ? {} : { soundLevel }),
  });
  const shots = [
    shot('一', 0, 1000, part(0, '声音', 0.6)),
    shot('二', 1000, 2000, part(1000, null)),
    shot('三', 2000, 3000, part(2000, '声音', 0.6)),
  ];
  expect(clipsOf(shots)).toHaveLength(1);
  expect(cues(...shots)).toEqual([
    ['声音', 0, 1000, 0, 1000, ''],
    ['声音', 2000, 3000, 2000, 1000, ''],
  ]);
  const made = cuesOf(shots, clipsOf(shots));
  expect(made.map(({ level }) => level)).toEqual([0.6, 0.6]);
  expect(new Set(made.map(({ key }) => key)).size).toBe(2);
});

/** 开头裁掉半秒，两个镜头接着放同一个视频。 */
const FIELD_SHOTS = [
  shot('甲', 0, 2500, video(500, 3000, '声音'), line('一', 700, 2000)),
  shot('乙', 2500, 6500, video(3000, 7000, '声音'), line('二', 3500, 5500)),
];

test('补的现场声和画面用同一截：裁掉开头，声音也从那里开始；接着放的几个镜头连着；配音照样放', () => {
  const field = { fieldId: '现场声', fieldLevel: 0.9 };
  const withField = (shot: TimelineShot): TimelineShot =>
    shot.picture.kind === 'video' ? { ...shot, picture: { ...shot.picture, ...field } } : shot;
  const shots = FIELD_SHOTS.map(withField);
  const cues = cuesOf(shots, clipsOf(shots)).filter(({ layer }) => layer === 'field');
  expect(cues).toHaveLength(1);
  const [first, last] = [shots[0]?.picture, shots.at(-1)?.picture];
  if (first?.kind !== 'video' || last?.kind !== 'video') throw new Error('没有视频');
  expect(cues[0]).toMatchObject({
    ...{ mediaId: '现场声', offsetMs: first.fromMs, lengthMs: last.toMs - first.fromMs },
    ...{ level: 0.9, isCut: true, lineIds: [], startMs: shots[0]?.startMs },
  });
  const plain = cuesOf(FIELD_SHOTS, clipsOf(FIELD_SHOTS));
  expect(cuesOf(shots, clipsOf(shots)).filter(({ layer }) => !layer)).toEqual(plain);
});
