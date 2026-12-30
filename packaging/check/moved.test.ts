import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Music } from '@green-fruit/shared';
import { settingsClient } from '../../apps/api/test/support.ts';
import type { Home } from '../../apps/cli/src/home.ts';
import { currentPlatform } from '../../apps/cli/src/tools.ts';
import { browserOf, gfsOk, query } from '../../test/support/gfs.ts';
import { test } from '../../test/support/home-test.ts';
import { makeStudio0010, voicesHeard } from '../../test/support/old-studio.ts';
import { makeRecording } from '../../test/support/recordings.ts';
import { dumpHome, type Expected } from './moved.ts';

/** 成片用的背景音乐：另外的文件，库里还有一列是自己算出来的。 */
async function addMusic(home: Home, me: ReturnType<typeof settingsClient>) {
  const [episode] = await query<{ id: string; work_id: string }>(
    home,
    'select id, work_id from episodes order by id limit 1',
  );
  const params = new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨夜' });
  const uploaded = await me.send('POST', `/api/works/${episode?.work_id}/musics?${params}`, {
    body: await makeRecording(),
    headers: { 'content-type': 'application/octet-stream' },
  });
  const musicId = uploaded.json<Music>().id;
  const saved = await me.send('PATCH', `/api/episodes/${episode?.id}/final-cut`, {
    body: {
      ...{ version: 1, saveId: crypto.randomUUID() },
      music: { musicId, fromMs: 0, volume: 40, ducks: true, fadesOut: true },
    },
  });
  if (saved.statusCode !== 200) throw new Error(saved.body);
}

/** 放在哪里，由 pack.ts 写明。 */
const out = process.env.MOVED_TO ?? '';

test('在这台机器上做一份“搬走”的，记下恢复之后应该有什么，给别的系统检查用', async ({
  emptyHome,
  expect,
}) => {
  expect(out).not.toBe('');
  // 什么都有一点：任务、候选、花费、配音、视频和供应商。
  const home = await emptyHome();
  const source = await makeStudio0010();
  await gfsOk(home.root, ['setup', '--from-docker', source.directory]);
  await source.pool.end();
  await rm(source.directory, { recursive: true });
  const browser = browserOf(home);
  await browser.signIn();
  const me = settingsClient(browser as unknown as Parameters<typeof settingsClient>[0]);
  await me.post('/api/providers', {
    requestId: crypto.randomUUID(),
    name: '服务器身份的 Bedrock',
    protocol: 'bedrock',
    auth: 'aws',
    region: 'us-east-1',
  });
  await addMusic(home, me);
  await voicesHeard(home, expect);

  const expected: Expected = { from: currentPlatform(), ...(await dumpHome(home)) };
  expect(expected.tables.final_cuts).toHaveLength(1);
  expect(Object.values(expected.keys)).toEqual(['sk-sand-very-secret-7f3a']);

  const usb = await mkdtemp(join(tmpdir(), 'gf-usb-'));
  await gfsOk(home.root, ['move', usb, '--yes']);
  const [made = ''] = await readdir(usb);
  await cp(join(usb, made), join(out, 'backup'), { recursive: true });
  await rm(usb, { recursive: true });
  await writeFile(join(out, 'expected.json'), JSON.stringify(expected));
});
