import { writeFile } from 'node:fs/promises';
import { change, settingsClient } from '../../apps/api/test/support.ts';
import type { Home } from '../../apps/cli/src/home.ts';
import { browserOf, gfsOk } from './gfs.ts';
import type { SandAi } from './sand-ai.ts';

export const KEY = 'sk-sand-very-secret-7f3a';

/** 装好的一份里有一个能提交的镜头，模型是 MAGI-2，供应商是假的。 */
export async function readyToSubmit(
  home: Home,
  fake: SandAi,
  /** 怎样启动。装好的包用它自己的命令。 */
  start: () => Promise<unknown> = () => gfsOk(home.root, ['start']),
) {
  await writeFile(
    home.options,
    Object.entries(fake.env)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(''),
  );
  await start();
  const browser = browserOf(home);
  await browser.signIn();
  const me = settingsClient(browser as unknown as Parameters<typeof settingsClient>[0]);
  await me.post('/api/providers', {
    requestId: crypto.randomUUID(),
    name: 'Sand.ai',
    protocol: 'sand_ai',
    auth: 'bearer',
    key: KEY,
  });
  /** 再来一个能提交的镜头。 */
  const newShot = async () => {
    const { shot, work } = await me.newReadyShot();
    await me.post(`/api/segments/${shot.segment.id}/video-model`, {
      videoModel: 'magi-2',
      replaces: null,
    });
    const { version } = (await me.send('GET', `/api/works/${work.id}`)).json<{ version: number }>();
    await me.send('PATCH', `/api/works/${work.id}`, {
      body: change(version, { videoMode: 'realtime' }),
    });
    return shot;
  };
  return { me, shot: await newShot(), newShot };
}
