import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describeTools } from '../../apps/api/src/agent/index.ts';
import type { Home } from '../../apps/cli/src/home.ts';
import { browserOf } from '../support/gfs.ts';
import { test as base } from '../support/home-test.ts';
import { type ClientName, openClient } from './clients.ts';
import { makeEpisode } from './episode.ts';
import type { Turn } from './fake-model.ts';

/*
 * 用真的 Claude Code 和 Codex，接假的模型，照给主人的说明装上插件，从一段剧本做到导出。假的模型只照写好的
 * 步骤调用工具，所以这里查的是插件装不装得上、说明读不读得到、工具和图片通不通，不是模型聪不聪明。
 */

const MAIN = resolve(import.meta.dirname, '../../apps/cli/src/main.ts');

interface Fixtures {
  open: (name: ClientName, home: Home) => ReturnType<typeof openClient>;
}
const test = base.extend<Fixtures>({
  // biome-ignore lint/correctness/noEmptyPattern: Vitest 要求第一个参数写成解构。
  open: async ({}, use) => {
    const opened: { root: string; stop: () => void }[] = [];
    await use(async (name, home) => {
      const root = await mkdtemp(join(tmpdir(), 'gf-agent-'));
      const client = await openClient(name, root, dirname(home.root));
      opened.push({ root, stop: client.stop });
      return client;
    });
    for (const { root, stop } of opened) {
      stop();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
});

/** 直接从仓库运行的，没有安装程序写的那个命令。 */
async function addCommand({ root }: Home) {
  const command = `#!/bin/sh\nGREEN_FRUIT_HOME='${root}' exec '${process.execPath}' '${MAIN}' "$@"\n`;
  await mkdir(join(root, 'bin'), { recursive: true });
  await writeFile(join(root, 'bin/gfs'), command, { mode: 0o700 });
}

/** 接 agent 之前的版本，没有 mcp 这个命令。 */
async function addOldCommand({ root }: Home) {
  await mkdir(join(root, 'bin'), { recursive: true });
  await mkdir(join(root, 'programs/current'), { recursive: true });
  await writeFile(join(root, 'bin/gfs'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
}

for (const name of ['claude', 'codex'] as const) {
  test.concurrent(`${name}：装上插件，读说明，从剧本做到导出；主人让它停下就停；不花钱`, async ({
    installedHome,
    open,
    expect,
  }) => {
    const home = await installedHome('.green-fruit');
    await addOldCommand(home);
    const client = await open(name, home);
    // 装着旧版时试过一次，更新之后新开对话就有全部工具，不会还记着旧的清单。
    await client.say('启动漫剧 studio', async (turn) => {
      expect((await turn.use('start_studio')).text).toContain('&& sh $d/install.sh 。');
      return '要先更新';
    });
    await rm(join(home.root, 'programs'), { recursive: true });
    await addCommand(home);
    client.startOver();
    const owner = browserOf(home);
    await makeEpisode(client, owner, (turn) => {
      // Claude Code 先只写工具的名字，要用时再读说明；Codex 一开始就全部给出来。
      for (const { name: tool } of describeTools()) {
        expect(turn.request).toContain(
          client.vendor === 'openai' ? `"${tool}"` : `${client.toolPrefix}${tool}`,
        );
      }
    });
  });

  test.concurrent(`${name}：没有装 studio、装的是旧版时，照样能对话，说得出怎么办`, async ({
    emptyHome,
    open,
    expect,
  }) => {
    const home = await emptyHome('.green-fruit');
    expect(existsSync(join(home.root, 'bin/gfs'))).toBe(false);
    const client = await open(name, home);
    const start = async (turn: Turn) => {
      const { text } = await turn.use('start_studio');
      return text;
    };
    const said = await client.say('启动漫剧 studio', async (turn) => {
      expect(await start(turn)).toContain('还没有装 studio');
      const { skill, trouble } = await client.readSkill(turn);
      expect(skill).toContain('references/trouble.md');
      expect(trouble).toContain('/docs/install.md');
      return '还没有装 studio';
    });
    expect(said).toContain('还没有装 studio');

    await addOldCommand(home);
    await client.say('再试一次', async (turn) => {
      expect(await start(turn)).toContain('&& sh $d/install.sh 。');
      return '要先更新';
    });
  });
}
