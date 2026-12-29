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
