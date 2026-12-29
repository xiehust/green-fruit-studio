import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Playable, rateFor, SyncPlayer } from '../src/shot/sync-player.ts';

/** 假的视频：时间由测试往前推，每个有自己的偏差。 */
class FakeVideo extends EventTarget {
  duration: number;
  paused = true;
  muted = true;
  playbackRate = 1;
  readyState = 4;
  seeking = false;
  #time = 0;
  /** 跳过几次。 */
  seeks = 0;
  /** 第一次播放时错开多少秒。 */
  readonly late: number;

  constructor(duration: number, late = 0) {
    super();
    this.duration = duration;
    this.late = late;
  }
  get currentTime() {
    return this.#time;
  }
  set currentTime(time: number) {
    this.#time = time;
    this.seeks += 1;
  }
  get ended() {
    return this.#time >= this.duration;
  }
  play() {
    this.paused = false;
    this.#time = Math.max(0, this.#time - this.late);
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  error: object | null = null;
  /** 读不到。 */
  fail() {
    this.error = {};
    this.readyState = 0;
    this.dispatchEvent(new Event('error'));
  }
  /** 重新读，这次读到了。 */
  load() {
    this.error = null;
    this.#time = 0;
    this.readyState = 4;
    this.dispatchEvent(new Event('loadedmetadata'));
    this.dispatchEvent(new Event('canplay'));
  }
  pass(seconds: number) {
    if (this.paused) return;
    this.#time = Math.min(this.duration, this.#time + seconds * this.playbackRate);
    if (this.ended) this.paused = true;
  }
}

let frames: (() => void)[] = [];
let all: FakeVideo[] = [];
beforeEach(() => {
  frames = [];
  all = [];
  vi.useFakeTimers({ toFake: ['performance'] });
});
afterEach(() => vi.useRealTimers());

function start(...videos: FakeVideo[]) {
  all = videos;
  const player = new SyncPlayer(
    (callback) => frames.push(callback),
    () => {
      frames = [];
    },
  );
  const detach = videos.map((video, index) =>
    player.attach(`${index + 1}`, video as unknown as Playable),
  );
  return { player, detach };
}
/** 过几秒，每秒 60 帧。 */
async function pass(seconds: number, step = 1 / 60) {
  for (let passed = 0; passed < seconds; passed += step) {
    vi.advanceTimersByTime(step * 1000);
    for (const video of all) video.pass(step);
    for (const frame of frames.splice(0)) frame();
    // 重新开始时要等一等各个视频。
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const spread = () => {
  const times = all.map((video) => video.currentTime);
  return Math.max(...times) - Math.min(...times);
};

test('差一点就调速度，差得多才跳，差得很少不管；已经在追的，追到很近才停', () => {
  expect(rateFor(0.01, 1)).toBe(1);
  expect(rateFor(0.01, 0.95)).toBeLessThan(1);
  expect(rateFor(0.05, 1)).toBeLessThan(1);
  expect(rateFor(-0.05, 1)).toBeGreaterThan(1);
  expect(rateFor(0.15, 1)).toBeGreaterThanOrEqual(0.75);
  expect(rateFor(0.5, 1)).toBeNull();
});

test('开始得有先有后，很快追上；有声音的那个速度不变', async () => {
  const { player } = start(new FakeVideo(5), new FakeVideo(5, 0.09), new FakeVideo(5));
  player.setSound('1');
  player.seek(1);
  player.play();
  await settle();
  expect(player.getState().playing).toBe(true);
  expect(spread()).toBeGreaterThan(0.08);
  const rates = new Set<number | undefined>();
  for (let index = 0; index < 60; index += 1) {
    await pass(1 / 60);
    rates.add(all[0]?.playbackRate);
  }
  expect(rates).toEqual(new Set([1]));
  expect(spread()).toBeLessThan(0.016);
  expect(all.map(({ muted }) => muted)).toEqual([false, true, true]);
});

test('长短不一样：短的停在最后，长的放完才停；循环时一起从头开始', async () => {
  const { player } = start(new FakeVideo(2), new FakeVideo(3));
  player.setSound('1');
  player.play();
  await settle();
  await pass(2.5);
  expect(player.getState()).toMatchObject({ playing: true, duration: 3 });
  expect(all[0]?.currentTime).toBe(2);
  await pass(0.7);
  expect(player.getState().playing).toBe(false);
  expect(player.time).toBe(3);

  player.setLoop(true);
  player.play();
  await settle();
  expect(all.map(({ currentTime }) => currentTime)).toEqual([0, 0]);
  await pass(3.2);
  await settle();
  expect(player.getState().playing).toBe(true);
  expect(player.time).toBeLessThan(1);
  expect(all.every(({ paused }) => !paused)).toBe(true);
});

test('有一个卡住时一起等，好了再一起接着放', async () => {
  const { player } = start(new FakeVideo(5), new FakeVideo(5));
  player.play();
  await settle();
  await pass(1);
  const [, stuck] = all as [FakeVideo, FakeVideo];
  stuck.readyState = 2;
  await pass(0.3);
  expect(player.getState()).toMatchObject({ playing: false, waiting: true });
  expect(all.every(({ paused }) => paused)).toBe(true);
  stuck.readyState = 4;
  stuck.dispatchEvent(new Event('canplay'));
  await settle();
  expect(player.getState()).toMatchObject({ playing: true, waiting: false });
  expect(spread()).toBeLessThan(0.001);
});

test('逐帧：先停下，停在一帧的中间，走不出头和尾', async () => {
  const { player } = start(new FakeVideo(1), new FakeVideo(1));
  player.play();
  await settle();
  await pass(0.51);
  player.step(1, 25);
  expect(player.getState().playing).toBe(false);
  const at = Math.round(player.time * 1000);
  expect(at % 40).toBe(20);
  player.step(1, 25);
  expect(Math.round(player.time * 1000)).toBe(at + 40);
  player.step(-1, 25);
  expect(Math.round(player.time * 1000)).toBe(at);
  player.step(1000, 25);
  expect(Math.round(player.time * 1000)).toBe(980);
  player.step(-1000, 25);
  expect(Math.round(player.time * 1000)).toBe(20);
  expect(spread()).toBe(0);
});

test('点了播放又马上暂停，不会等一会儿自己放起来；拿掉全部视频就停下', async () => {
  const { player, detach } = start(new FakeVideo(5), new FakeVideo(5));
  player.play();
  player.pause();
  await settle();
  expect(player.getState()).toMatchObject({ playing: false, waiting: false });
  expect(all.every(({ paused }) => paused)).toBe(true);
  player.play();
  await settle();
  for (const remove of detach) remove();
  expect(player.getState().playing).toBe(false);
});

test('有一个读不到时，其余的照样一起放、逐帧、拖进度；重新读到之后又跟上', async () => {
  const bad = new FakeVideo(9);
  const { player } = start(new FakeVideo(5), bad, new FakeVideo(5, 0.05));
  player.setSound('1');
  bad.fail();
  expect(player.getState()).toMatchObject({ broken: { 2: 'failed' }, duration: 5, problem: '' });
  player.play();
  await settle();
  expect(player.getState()).toMatchObject({ playing: true, problem: '' });
  await pass(1);
  expect(player.time).toBeCloseTo(1, 1);
  expect(all[2]?.currentTime).toBeCloseTo(1, 1);
  expect(bad.paused).toBe(true);

  player.retry('2');
  expect(player.getState().broken).toEqual({});
  await pass(0.5);
  expect(bad.paused).toBe(false);
  expect(spread()).toBeLessThan(0.03);

  // 放到一半读不到了，也不停。
  bad.fail();
  await pass(0.5);
  expect(player.getState()).toMatchObject({ playing: true, broken: { 2: 'failed' } });
  expect(player.time).toBeCloseTo(2, 1);
  player.pause();
  player.seek(3);
  player.step(1, 24);
  expect(all[0]?.currentTime).toBe(all[2]?.currentTime);
});

test('放的时候才发现放不了的，也只去掉它；全都读不到时不会一直转', async () => {
  const bad = new FakeVideo(5);
  bad.play = () => Promise.reject(new Error('The element has no supported sources.'));
  const { player } = start(new FakeVideo(5), bad);
  player.play();
  await settle();
  expect(player.getState()).toMatchObject({
    playing: true,
    broken: { 2: 'failed' },
    problem: '',
  });
  all[0]?.fail();
  expect(player.getState()).toMatchObject({ playing: false, waiting: false });
  player.play();
  expect(player.getState()).toMatchObject({ playing: false, waiting: false });
});

test('浏览器不让出声时用中文说明，不当成视频坏了', async () => {
  const video = new FakeVideo(5);
  video.play = () => Promise.reject(new DOMException('play() failed', 'NotAllowedError'));
  const { player } = start(video);
  player.play();
  await settle();
  expect(player.getState()).toMatchObject({
    playing: false,
    broken: {},
    problem: '浏览器没有让它开始放，请再点一次播放',
  });
});

test('有一个一直没有回答：最多等一秒，别的先放，进度照样走；它读到之后自己跟上，不让别的停', async () => {
  const slow = new FakeVideo(9);
  slow.readyState = 0;
  slow.duration = Number.NaN;
  const { player } = start(slow, new FakeVideo(5), new FakeVideo(5, 0.05));
  // 放的正好是它的声音，也不能以它为准。
  player.setSound('1');
  const moved: number[] = [];
  player.onTime((time) => moved.push(time));
  player.play();
  await settle();
  expect(player.getState().waiting).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(player.getState()).toMatchObject({
    playing: true,
    broken: { 1: 'loading' },
    duration: 5,
    problem: '',
  });
  await pass(1);
  expect(player.time).toBeCloseTo(1, 1);
  expect(moved.at(-1)).toBeCloseTo(1, 1);

  slow.readyState = 4;
  slow.duration = 5;
  slow.dispatchEvent(new Event('loadedmetadata'));
  slow.dispatchEvent(new Event('canplay'));
  expect(player.getState().broken).toEqual({});
  await pass(1);
  expect(player.getState().playing).toBe(true);
  expect(player.time).toBeCloseTo(2, 1);
  expect(spread()).toBeLessThan(0.03);
});

test('一个都没有读到时接着等，有一个好了就先放它', async () => {
  const [first, second] = [new FakeVideo(5), new FakeVideo(5)];
  for (const video of [first, second]) video.readyState = 0;
  const { player } = start(first, second);
  player.play();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(player.getState()).toMatchObject({ playing: false, waiting: true, broken: {} });
  second.readyState = 4;
  second.dispatchEvent(new Event('canplay'));
  await settle();
  expect(player.getState()).toMatchObject({ playing: true, broken: { 1: 'loading' } });
});

test('半分钟还没有回答就当成读不到，可以重试；之后又读到了，照样加回来', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const [slow, good, only] = [new FakeVideo(5), new FakeVideo(5), new FakeVideo(5)];
  for (const video of [slow, only]) video.readyState = 0;
  const { player } = start(slow, good);
  player.play();
  await vi.advanceTimersByTimeAsync(1100);
  expect(player.getState()).toMatchObject({ playing: true, broken: { 1: 'loading' } });
  await vi.advanceTimersByTimeAsync(30_000);
  // 别的照样在放。
  expect(player.getState()).toMatchObject({ playing: true, broken: { 1: 'failed' } });
  slow.readyState = 4;
  slow.dispatchEvent(new Event('canplay'));
  expect(player.getState().broken).toEqual({});
  await vi.advanceTimersByTimeAsync(60_000);
  expect(player.getState().broken).toEqual({});

  // 只有一个：写明没有读到，不一直转。
  const { player: single } = start(only);
  single.play();
  await vi.advanceTimersByTimeAsync(31_100);
  expect(single.getState()).toMatchObject({
    playing: false,
    waiting: false,
    broken: { 1: 'failed' },
  });
  // 重试又一直没有回答，再等半分钟。
  only.load = () => {};
  single.retry('1');
  expect(single.getState().broken).toEqual({ 1: 'loading' });
  await vi.advanceTimersByTimeAsync(30_100);
  expect(single.getState().broken).toEqual({ 1: 'failed' });
});
