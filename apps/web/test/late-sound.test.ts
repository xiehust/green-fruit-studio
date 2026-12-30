import type { Cue } from '@green-fruit/shared';
import { afterEach, expect, test, vi } from 'vitest';
import { MusicTrack } from '../src/preview/music.ts';
import { Sounds } from '../src/preview/sounds.ts';

/** 假的声卡，只记下什么时候开始、从哪里放、放多久。 */
class FakeContext {
  currentTime = 0;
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
    const start = (at: number, offset: number, length?: number) =>
      this.starts.push({ at, offset, length });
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
  expect(context.starts).toEqual([
    { at: COUNTED_AT + LATE_S, offset: expect.closeTo(0.512, 6), length: undefined },
    { at: COUNTED_AT + LATE_S, offset: expect.closeTo(0.512, 6), length: expect.closeTo(1.988, 6) },
    { at: 11, offset: 0.5, length: undefined },
  ]);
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
  expect(first).toEqual({
    ...{ at: COUNTED_AT + LATE_S, offset: expect.closeTo(2.012, 6) },
    length: expect.closeTo(2.988, 6),
  });
  expect(second).toMatchObject({ at: 13, offset: 0 });
});
