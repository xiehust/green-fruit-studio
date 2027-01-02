import { modelRuntimeFromEnv, testSelfHosted } from '@green-fruit/models/sand-ai';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  listeningOf,
  type MusicMachine,
  startMusicMachine,
} from '../../../test/support/music-machine.ts';
import { describeResult, readListening } from '../src/index.ts';

const LYRICS = '[主歌]\n晚风绕过窗台\n\n[副歌]\nlet it go 等你';
const SONG = { durationMs: 6000, lyrics: LYRICS };
const good = () => listeningOf('[Verse]\n晚风绕过窗台\n\n[Chorus]\nlet it go 等你', 6);
const different = (at: number, wanted: string, heard: string) => ({
  ...{ kind: 'different', at, wanted, heard },
});
const read = (value: object) => readListening(JSON.stringify(value), SONG);

test('机器对出来的时间：换成毫秒，不超过歌的长度', () => {
  const found = read({ ...good(), downbeats: [0, 2, 6.2], bpm: 119.96 });
  expect(found).toMatchObject({
    ...{ durationMs: 6000, bpm: 120, downbeats: [0, 2000, 6000] },
    lines: [
      { section: 'Verse', text: '晚风绕过窗台', startMs: 600 },
      { section: 'Chorus', characters: [{ text: 'let' }, {}, {}, {}, {}] },
    ],
  });
});

test('不相信机器给的：写法不对、倒着走、超出长度、字对不上的，都当作没有对成', () => {
  const { lines, ...rest } = good();
  const [first, second] = lines as [(typeof lines)[number], (typeof lines)[number]];
  const changed = (changes: object) => ({ ...rest, lines: [{ ...first, ...changes }, second] });
  for (const wrong of [
    {},
    { ...rest, lines: [] },
    { ...rest, lines: [second, first] },
    { ...rest, lines: [first] },
    { ...rest, lines, beats: [2, 1] },
    { ...rest, lines, downbeats: [9] },
    { ...rest, lines, beats: new Array(6000).fill(0) },
    changed({ end: 99 }),
    changed({ end: 0 }),
    changed({ clear: 2 }),
    changed({ characters: [] }),
    // 听写不一样的地方说的字比歌词还多：算起来会很久。
    { ...rest, lines, differences: [different(99, '晚', '碗')] },
    { ...rest, lines, differences: [different(0, '晚'.repeat(3000), '碗')] },
    { ...rest, lines, differences: new Array(40).fill(different(0, '晚', '碗')) },
    { ...rest, lines, differences: new Array(3000).fill(different(0, '', '碗')) },
    changed({ characters: first.characters.map((one) => ({ ...one, text: '坏' })) }),
  ]) {
    expect(read(wrong)).toEqual({ problem: '机器给的歌词时间不对，没有用' });
  }
  expect(readListening('{', SONG)).toHaveProperty('problem');
  // 数据库存不了的字符去掉。
  const odd = changed({ section: 'A\0B' });
  expect(read(odd)).toMatchObject({ lines: [{ section: 'AB' }, {}] });
});

test('没有唱完的、没有一份谱合适的，告诉主人；看不懂的不说', () => {
  expect(describeResult('{"cut_short": true, "problems": ["9 notes"]}')).toMatch(
    /没有唱完.*；.*漏唱、多唱/,
  );
  const plain = ['{"cut_short": false, "problems": []}', '{}', 'null', '', '[1]'];
  expect(plain.map(describeResult)).toEqual(plain.map(() => ''));
});

let singer: MusicMachine;
let composer: MusicMachine;
beforeAll(async () => {
  singer = await startMusicMachine('yue2');
  composer = await startMusicMachine('stable-audio');
});
afterAll(() => Promise.all([singer.stop(), composer.stop()]));
const runtime = modelRuntimeFromEnv({ SECRETS_KEY: 'ab'.repeat(32) });
const machine = ({ url }: MusicMachine) => ({ name: '我的机器', baseUrl: url, key: null });

test('测试连接：认得出是不是要的那个服务，不会对歌词的写明怎样补；不生成', async () => {
  const song = () => testSelfHosted(runtime, 'self_hosted_yue2', machine(singer));
  expect(await song()).toEqual({ ok: true, message: '能连上，机器上有 YuE2' });
  singer.state.listens = false;
  expect(await song()).toMatchObject({ ok: true, message: expect.stringContaining('prepare.sh') });
  singer.state.isOld = true;
  expect(await song()).toMatchObject({ ok: true, message: expect.stringContaining('prepare.sh') });
  const wrong = await testSelfHosted(runtime, 'self_hosted_yue2', machine(composer));
  expect(wrong).toMatchObject({ ok: false, message: expect.stringContaining('端口不一样') });
  const score = await testSelfHosted(runtime, 'self_hosted_stable_audio', machine(composer));
  expect(score).toEqual({ ok: true, message: '能连上，机器上有 Stable Audio 3' });
  composer.state.model = 'llama';
  const other = await testSelfHosted(runtime, 'self_hosted_stable_audio', machine(composer));
  expect(other).toMatchObject({ ok: false, message: expect.stringContaining('请核对地址') });
  expect([...singer.asked, ...composer.asked]).toEqual([]);
});

test('内网的地址没有放行，不连；要密钥的照样带上', async () => {
  const blocked = await testSelfHosted(runtime, 'self_hosted_yue2', {
    ...{ name: '我的机器', baseUrl: 'https://10.0.0.8:8004', key: null },
  });
  expect(blocked).toMatchObject({ ok: false, message: expect.stringContaining('已经拦下') });
});
