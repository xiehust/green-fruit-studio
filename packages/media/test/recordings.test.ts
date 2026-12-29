import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { makeImage } from '../../../test/support/images.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { convertRecording, runFfmpeg, UnsuitableMediaError } from '../src/index.ts';

let directory: string;
const at = (name: string) => join(directory, name);
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
});
afterEach(() => rm(directory, { recursive: true }));

let count = 0;
async function convert(bytes: Buffer | string) {
  count += 1;
  const output = at(`${count}.wav`);
  await writeFile(at(`${count}`), bytes);
  return { info: await convertRecording(at(`${count}`), output), output };
}

test.each(['wav', 'mp3', 'm4a'] as const)(
  '%s 转成同一种 WAV，时长不变，不留下位置和名称',
  async (format) => {
    const bytes = await makeRecording({ format });
    const { info, output } = await convert(bytes);
    expect(info.contentType).toBe('audio/wav');
    expect(Math.abs(info.durationMs - 1500)).toBeLessThan(120);
    const converted = await readFile(output);
    expect(converted.toString('latin1')).not.toMatch(/31\.23|LIST/);
    expect(converted.includes('家里录的')).toBe(false);
    // 单声道，48000 赫兹，16 位。
    expect([converted.readUInt16LE(22), converted.readUInt32LE(24)]).toEqual([1, 48_000]);
  },
);

test('没有写总长的 MP3 也能用', async () => {
  // 前一半安静、后一半有声音时，按开头的码率估出来的总长会差很多。
  const quietFirst = "volume='if(lt(t,2),0,1)':eval=frame";
  const options = ['-write_xing', '0', '-q:a', '0', '-af', quietFirst];
  const bytes = await makeRecording({ format: 'mp3', seconds: 4, options });
  const { durationMs } = (await convert(bytes)).info;
  expect(Math.abs(durationMs - 4000)).toBeLessThan(120);
});

test('带封面的 M4A 是录音，不是视频', async () => {
  await writeFile(at('cover.png'), await makeImage());
  await writeFile(at('plain.m4a'), await makeRecording({ format: 'm4a' }));
  await runFfmpeg(
    [
      ...['-i', at('plain.m4a'), '-i', at('cover.png'), '-map', '0:a', '-map', '1:v'],
      ...['-c', 'copy', '-disposition:v:0', 'attached_pic'],
    ],
    at('covered.m4a'),
  );
  expect((await convert(await readFile(at('covered.m4a')))).info.contentType).toBe('audio/wav');
});

test.each<[string, boolean, { seconds?: number; options?: string[] }]>([
  ['平常的音量', false, {}],
  ['轻声说话', false, { options: ['-af', 'volume=-20dB'] }],
  ['很短的一个字', false, { seconds: 0.35 }],
  [
    '大部分时间在停顿',
    false,
    { seconds: 10, options: ['-af', "volume='if(lt(t,9),0,1)':eval=frame"] },
  ],
  ['没有录上声音', true, { options: ['-af', 'volume=0'] }],
  ['只有很轻的底噪', true, { options: ['-af', 'volume=-50dB'] }],
])('几乎没有声音的录音照样收下，但要标出来：%s', async (_what, quiet, options) => {
  expect((await convert(await makeRecording(options))).info.quiet).toBe(quiet);
});

test('太长、太短、截断、不是录音的都不收，说清楚要什么', async () => {
  const reasonOf = async (bytes: Buffer | string) => {
    const error = await convert(bytes).then(
      () => new Error('收下了'),
      (reason) => reason,
    );
    expect(error).toBeInstanceOf(UnsuitableMediaError);
    return (error as Error).message;
  };
  expect(await reasonOf(await makeRecording({ seconds: 31 }))).toContain('最多 30 秒');
  expect(await reasonOf(await makeRecording({ seconds: 0.1 }))).toContain('太短');
  const wav = await makeRecording({ seconds: 4 });
  // 自己听着可能是好的，所以要写明怎么办。
  expect(await reasonOf(wav.subarray(0, wav.length / 2))).toMatch(/不完整.*另存为 M4A 再传/);
  const m4a = await makeRecording({ format: 'm4a', seconds: 4 });
  expect(await reasonOf(m4a.subarray(0, m4a.length / 2))).toContain('WAV、MP3 或 M4A');
  expect(await reasonOf(await makeImage())).toContain('WAV、MP3 或 M4A');
  expect(await reasonOf('不是录音')).toContain('WAV、MP3 或 M4A');

  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=1'], at('video.mp4'));
  expect(await reasonOf(await readFile(at('video.mp4')))).toContain('这是视频');
});

test('播放列表之类会去读别的文件的格式，连试都不试', async () => {
  await writeFile(at('secret.wav'), await makeRecording());
  for (const list of [
    "ffconcat version 1.0\nfile 'secret.wav'\n",
    '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:1.5,\nsecret.wav\n#EXT-X-ENDLIST\n',
  ]) {
    await expect(convert(list)).rejects.toThrow('WAV、MP3 或 M4A');
  }
});
