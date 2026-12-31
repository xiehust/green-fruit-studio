import type { Cue } from '@green-fruit/shared';
import { afterEach, expect, test, vi } from 'vitest';
import { MusicTrack } from '../src/preview/music.ts';
import { Sounds } from '../src/preview/sounds.ts';

/**
 * 假的声卡，记下真的从什么时候开始、从哪里放、放多久。每次排的时候都正好又取走一截，时间已经过去的就马上从写的位置放，和真的
 * 浏览器一样。
 */
class FakeContext {
  currentTime = 0;
  readonly baseLatency = 0.01;
  readonly starts: { at: number; offset: number; length: number | undefined }[] = [];
  readonly destination = {};
  createGain() {
    const change = () => {};
    const gain = {
      ...{ value: 1, setValueAtTime: change, linearRampToValueAtTime: change },
      cancelScheduledValues: change,
    };
    return { gain, connect: change };
  }
  createBufferSource() {
    const start = (at: number, offset: number, length?: number) => {
      this.currentTime += this.baseLatency;
      this.starts.push({ at: Math.max(at, this.currentTime), offset, length });
    };
    return { buffer: null, connect: () => {}, stop: () => {}, start };
  }
  createBuffer(_channels: number, frames: number, rate: number) {
    return { duration: frames / rate, getChannelData: () => new Float32Array(frames) };
  }
  decodeAudioData = async () => ({ duration: 3 });
}
const fake = () => {
  const context = new FakeContext();
  return { context, real: context as unknown as AudioContext };
};
afterEach(() => vi.unstubAllGlobals());

/** 声卡在 10 秒的时候算好从整集的第 0 秒放起，真的排的时候已经又走了 12 毫秒。 */
const COUNTED_AT = 10;
const LATE_S = 0.012;
const near = (value: number) => expect.closeTo(value, 6);
const atContext = (episodeMs: number) => COUNTED_AT + episodeMs / 1000;

test('算好再排的时候声卡又走了几毫秒，配音跳过这几毫秒，和画面照样对得上', async () => {
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(8)));
  const { context, real } = fake();
  const loaded = Promise.withResolvers<void>();
  const sounds = new Sounds(real, { onLoaded: loaded.resolve, onProgress: () => {} });
  const cue = {
    ...{ key: 'a', mediaId: 'a', startMs: 0, endMs: 3000, offsetMs: 500, isCut: false },
    ...{ shotIds: [], lineIds: [], instead: [] },
  };
  const cues: Cue[] = [
    { ...cue, lengthMs: null },
    { ...cue, key: 'b', lengthMs: 2000 },
    // 还没有到的，不受影响。
    { ...cue, key: 'c', startMs: 1000, lengthMs: null },
    // 剩下的比晚的还短，不放。
    { ...cue, key: 'd', lengthMs: 5 },
  ];
  sounds.keep(cues);
  await loaded.promise;
  context.currentTime = COUNTED_AT + LATE_S;
  sounds.schedule(cues, 0, atContext);
  expect(context.starts).toHaveLength(3);
  const [whole, part, later] = context.starts;
  if (!whole || !part) throw new Error('没有排');
  for (const { at, offset } of [whole, part]) {
    expect(at).toBeGreaterThan(COUNTED_AT + LATE_S);
    // 跳过太多的话，开头听不到。
    expect(at).toBeLessThan(COUNTED_AT + LATE_S + 0.05);
    expect(offset).toEqual(near(0.5 + at - COUNTED_AT));
  }
  expect(whole.length).toBeUndefined();
  expect(part.length).toEqual(near(2 - (part.at - COUNTED_AT)));
  expect(later).toEqual({ at: 11, offset: 0.5, length: undefined });
});

test('音乐也一样，第一截晚了几毫秒，第二截仍然正好接上', async () => {
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(960_000), { status: 206 }));
  const { context, real } = fake();
  const track = new MusicTrack(real, real.createGain(), () => {});
  const levels = [{ atMs: 0, level: 1 }];
  track.set({ mediaId: 'm', fromMs: 2000, startMs: 0, endMs: 60_000, levels });
  track.keep(0);
  await vi.waitFor(() => expect(track.isSettled(5000)).toBe(true));
  context.currentTime = COUNTED_AT + LATE_S;
  track.schedule(0, atContext);
  const [first, second] = context.starts;
  if (!first) throw new Error('没有排');
  expect(first.offset).toEqual(near(2 + first.at - COUNTED_AT));
  expect(first.length).toEqual(near(3 - (first.at - COUNTED_AT)));
  expect(second).toMatchObject({ at: 13, offset: 0 });
});
