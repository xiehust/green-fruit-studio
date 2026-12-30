import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentOverview, FinalView } from '@green-fruit/shared';
import { afterAll, beforeAll, vi } from 'vitest';
import { browserOf, gfsOk } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { startMcp } from '../../../test/support/mcp.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { settingsClient } from '../../api/test/support.ts';
import { readOwnerMusic } from '../src/novel/owner-file.ts';

vi.setConfig({ testTimeout: 120_000 });

let root = '';
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'gf-music-')));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (name: string, content: string | Buffer) => {
  const path = join(root, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return path;
};

test('四种声音都读得了，内容一字节不差；只交文件名', async ({ expect }) => {
  for (const format of ['wav', 'mp3', 'm4a', 'flac'] as const) {
    const content = await makeRecording({ format });
    const path = put(`音 乐/${format}.${format.toUpperCase()}`, content);
    const read = await readOwnerMusic(path, join(root, 'studio'));
    expect(read.name).toBe(`${format}.${format.toUpperCase()}`);
    expect(read.content.equals(content)).toBe(true);
  }
});

test('不是音乐的、位置不对的、链接、管道、目录、太大的、像是有密钥的，都不读，也不说里面有什么', async ({
  expect,
}) => {
  const wav = await makeRecording();
  const secret = `AKIA${'A'.repeat(16)}`;
  put('.ssh/a.mp3', wav);
  put('studio/data/a.wav', wav);
  symlinkSync(put('平常/a.wav', wav), join(root, '链接.wav'));
  symlinkSync(join(root, '.ssh'), join(root, '目录链接'));
  mkdirSync(join(root, '目录.mp3'));
  execFileSync('mkfifo', [join(root, '管道.mp3')]);
  truncateSync(put('太大.wav', wav), 101 * 1024 * 1024);
  for (const [path, why] of [
    [join(root, '.ssh/a.mp3'), '这个位置不能读'],
    [join(root, '平常/../studio/data/a.wav'), '这个位置不能读'],
    [join(homedir(), 'Library/Keychains/a.wav'), '这个位置不能读'],
    ['/proc/self/a.wav', '这个位置不能读'],
    [join(root, '链接.wav'), '链接'],
    [join(root, '目录链接/a.mp3'), '链接'],
    [join(root, '目录.mp3'), '不是一个文件'],
    [join(root, '管道.mp3'), '不是一个文件'],
    [join(root, '太大.wav'), '最多读 100 MB'],
    [join(root, '没有.wav'), '没有这个文件'],
    ['平常/a.wav', '完整的路径'],
    [put('钥匙.pem', secret), '只能放 WAV、MP3、M4A 或 FLAC'],
    [
      put('钥匙.mp3', `-----BEGIN PRIVATE KEY-----\n${secret}`),
      '不是 WAV、MP3、M4A 或 FLAC 的声音',
    ],
    [put('假的.mp3', `ID3\n${secret}`), '像是有密钥'],
  ] as const) {
    const error = await readOwnerMusic(path, join(root, 'studio')).catch((one: Error) => one);
    expect([path, String(error)]).toEqual([path, expect.stringContaining(why)]);
    expect(String(error)).not.toContain(secret);
  }
});

test('从插件放进成片：真的 gfs mcp 读文件，studio 存好用上；读不了的写明，什么都不改；路径不留下', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const browser = browserOf(home);
  await browser.signIn();
  const me = settingsClient(browser as unknown as Parameters<typeof settingsClient>[0]);
  const { episode, work } = await me.newReadyShot({ texts: ['走吧。'] });
  const view = async () =>
    (await browser.send('GET', `/api/episodes/${episode.id}/final`)).json<FinalView>();
  // 压不小的内容，看大的文件也交得过去。
  const path = put('配乐/片尾曲.wav', await makeRecording({ seconds: 60 }));
  const agent = await startMcp(home.root);
  const edit = async (file: string, owner_words = '可以，就用这段') =>
    agent.use('edit_final', {
      ...{ episodeId: episode.id, version: (await view()).cut.version, owner_words },
      music: { file, volume: 30 },
    });
  const wrong = await edit(join(root, '.藏着/a.wav'));
  expect([wrong.isError, wrong.text]).toEqual([true, expect.stringContaining('这个位置不能读')]);
  const unasked = await edit(path, '');
  expect([unasked.isError, unasked.text]).toEqual([true, expect.stringContaining('先问他')]);
  expect((await view()).musics).toEqual([]);

  const done = await edit(path);
  expect([done.isError, done.text]).toEqual([false, expect.stringContaining('改好了')]);
  expect(await view()).toMatchObject({
    musics: [{ name: '片尾曲', durationMs: 60_000 }],
    cut: { music: { volume: 30 } },
  });
  const seen = (await browser.send('GET', `/api/agent?workId=${work.id}`)).body;
  expect((JSON.parse(seen) as AgentOverview).activities[0]?.summary).toContain('“片尾曲”');
  expect(seen).not.toContain(root);
  expect(readdirSync(join(root, '配乐'))).toEqual(['片尾曲.wav']);
  // 没有在运行时说明，不当成出错。
  await gfsOk(home.root, ['stop']);
  const stopped = await agent.use('edit_final', {
    ...{ episodeId: episode.id, version: 2, owner_words: '可以', music: { file: path } },
  });
  expect(stopped.text).toContain('没有在运行');
  await agent.leave();
});
