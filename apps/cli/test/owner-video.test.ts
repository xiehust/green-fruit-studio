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
import type { AgentOverview } from '@green-fruit/shared';
import { afterAll, beforeAll, vi } from 'vitest';
import { browserOf, gfsOk } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { startMcp } from '../../../test/support/mcp.ts';
import { makeVideo } from '../../../test/support/videos.ts';
import { settingsClient } from '../../api/test/support.ts';
import { DoorClosedError } from '../src/agent-door.ts';
import { homeAt } from '../src/home.ts';
import { importVideos } from '../src/mcp-server.ts';
import { readOwnerVideo } from '../src/novel/owner-file.ts';

vi.setConfig({ testTimeout: 120_000 });

let root = '';
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'gf-video-')));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (name: string, content: string | Buffer) => {
  const path = join(root, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return path;
};

test('四种视频都读得了，内容一字节不差；只交文件名', async ({ expect }) => {
  for (const extension of ['mp4', 'mov', 'mkv', 'webm'] as const) {
    const codec =
      extension === 'webm' ? ['-c:v', 'libvpx-vp9', '-deadline', 'realtime'] : undefined;
    const content = await makeVideo({
      ...{ extension, seconds: 0.5, hasSound: false },
      ...(codec ? { codec } : {}),
    });
    const path = put(`海 边/${extension}.${extension.toUpperCase()}`, content);
    const read = await readOwnerVideo(path, join(root, 'studio'));
    expect(read.name).toBe(`${extension}.${extension.toUpperCase()}`);
    expect(read.content.equals(content)).toBe(true);
  }
});

test('不是视频的、位置不对的、链接、管道、目录、太大的、像是有密钥的，都不读，也不说里面有什么', async ({
  expect,
}) => {
  const video = await makeVideo({ seconds: 0.5, hasSound: false });
  const secret = `AKIA${'A'.repeat(16)}`;
  put('.ssh/a.mp4', video);
  put('studio/data/a.mp4', video);
  symlinkSync(put('平常/a.mp4', video), join(root, '链接.mp4'));
  symlinkSync(join(root, '.ssh'), join(root, '目录链接'));
  mkdirSync(join(root, '目录.mp4'));
  execFileSync('mkfifo', [join(root, '管道.mp4')]);
  truncateSync(put('太大.mp4', video), 301 * 1024 * 1024);
  for (const [path, why] of [
    [join(root, '.ssh/a.mp4'), '这个位置不能读'],
    [join(root, '平常/../studio/data/a.mp4'), '这个位置不能读'],
    [join(homedir(), 'Library/Keychains/a.mp4'), '这个位置不能读'],
    ['/proc/self/a.mp4', '这个位置不能读'],
    [join(root, '链接.mp4'), '链接'],
    [join(root, '目录链接/a.mp4'), '链接'],
    [join(root, '目录.mp4'), '不是一个文件'],
    [join(root, '管道.mp4'), '不是一个文件'],
    [join(root, '太大.mp4'), '最多读 300 MB'],
    [join(root, '没有.mp4'), '没有这个文件'],
    ['平常/a.mp4', '完整的路径'],
    [put('清单.m3u8', '#EXTM3U'), '只能导入 MP4、MOV、WebM 或 MKV'],
    [put('假的.mp4', `#EXTM3U\n${secret}`), '不是 MP4、MOV、WebM 或 MKV 的视频'],
    [put('藏着.mp4', `\0\0\0\x18ftypisom\n${secret}`), '像是有密钥'],
  ] as const) {
    const error = await readOwnerVideo(path, join(root, 'studio')).catch((one: Error) => one);
    expect([path, String(error)]).toEqual([path, expect.stringContaining(why)]);
    expect(String(error)).not.toContain(secret);
  }
});

test('一个等太久、studio 中途停下：前面导好的照样说，不确定的不说成没有导入', async ({
  expect,
}) => {
  const bytes = await makeVideo({ seconds: 0.5, hasSound: false });
  const videos = ['一', '二', '三', '四', '五'].map((name) => ({
    shotId: crypto.randomUUID(),
    file: put(`几个/${name}.mp4`, bytes),
  }));
  const asked: string[] = [];
  const answers = [
    () => ({ isError: false, content: [{ type: 'text' as const, text: '一.mp4 导好了。' }] }),
    () => Promise.reject(new Error('等了太久没有回答')),
    () => ({ isError: false, content: [{ type: 'text' as const, text: '三.mp4 导好了。' }] }),
    () => Promise.reject(new DoorClosedError()),
  ];
  const said = await importVideos(homeAt(join(root, 'studio')), { videos }, async (_, { name }) => {
    asked.push(name);
    const answer = answers[asked.length - 1];
    if (!answer) throw new Error('不该再交');
    return answer();
  });
  expect(asked).toEqual(['一.mp4', '二.mp4', '三.mp4', '四.mp4']);
  const [first] = said.content;
  const text = first?.type === 'text' ? first.text : '';
  expect(said.isError).toBe(false);
  for (const words of [
    ...['导入了 2 个，3 个没有导成', '一.mp4 导好了', '三.mp4 导好了'],
    ...['第 2 个没有收到回答，不确定有没有导成', '第 4 个没有做完', '后面 1 个没有交'],
  ]) {
    expect(text).toContain(words);
  }
});

test('一次给几个镜头导入：真的 gfs mcp 读文件，一个不行不影响别的，路径不留下；备份带上它，恢复时不当成花过钱', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const signIn = async () => {
    const browser = browserOf(home);
    await browser.signIn();
    return settingsClient(browser as unknown as Parameters<typeof settingsClient>[0]);
  };
  let me = await signIn();
  const { work, scene, shot: first } = await me.newStory();
  const second = await me.newShot(scene.id);
  const tall = { size: '360x640', seconds: 1 };
  const one = put('成片素材/一.mp4', await makeVideo(tall));
  const two = put('成片素材/二.mov', await makeVideo({ ...tall, extension: 'mov' }));
  const wide = put('成片素材/横的.mp4', await makeVideo({ seconds: 1 }));
  const agent = await startMcp(home.root);
  const done = await agent.use('import_videos', {
    videos: [
      { shotId: first.id, file: one },
      { shotId: first.id, file: join(root, '.藏着/a.mp4') },
      { shotId: second.id, file: wide },
      { shotId: second.id, file: two },
    ],
    owner_words: '用素材里的这几个',
  });
  expect(done.isError).toBe(false);
  for (const words of ['导入了 2 个，2 个没有导成', '这个位置不能读', '这个视频是横的']) {
    expect(done.text).toContain(words);
  }
  const names = async (id: string) =>
    (await me.shotJobs(id)).candidates.map(({ imported }) => imported?.name);
  expect([await names(first.id), await names(second.id)]).toEqual([['一.mp4'], ['二.mov']]);
  const seen = (await me.send('GET', `/api/agent?workId=${work.id}`)).body;
  const steps = (JSON.parse(seen) as AgentOverview).activities.filter(
    ({ status }) => status === 'done',
  );
  expect(steps).toHaveLength(2);
  expect(seen).not.toContain(root);
  expect(readdirSync(join(root, '成片素材'))).toHaveLength(3);
  await agent.leave();

  await gfsOk(home.root, ['backup']);
  const again = await me.send(
    'POST',
    `/api/shots/${second.id}/videos?${new URLSearchParams({ requestId: crypto.randomUUID(), name: '后来的.mp4' })}`,
    {
      body: await makeVideo(tall),
      headers: { 'content-type': 'application/octet-stream' },
    },
  );
  expect(again.statusCode).toBe(201);
  const [backup = ''] = readdirSync(home.backups).map((name) => join(home.backups, name));
  const restored = await gfsOk(home.root, ['restore', backup, '--yes']);
  expect(restored).toContain('备份之后没有提交过要花真钱的任务');
  me = await signIn();
  expect([await names(first.id), await names(second.id)]).toEqual([['一.mp4'], ['二.mov']]);
});
