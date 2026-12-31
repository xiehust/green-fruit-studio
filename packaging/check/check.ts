import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir, networkInterfaces, release, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { About, Episode, SegmentPreviz, Shot, Work, WorkEpisodes } from '@green-fruit/shared';
import { homeAt } from '../../apps/cli/src/home.ts';
import { readLocal } from '../../apps/cli/src/local-web.ts';
import { readSettings } from '../../apps/cli/src/settings.ts';
import { readState } from '../../apps/cli/src/state.ts';
import { currentPlatform, speechModelsOf } from '../../apps/cli/src/tools.ts';
import { type ClientName, openClient } from '../../test/agents/clients.ts';
import { makeEpisode } from '../../test/agents/episode.ts';
import { adaptNovel } from '../../test/agents/novel.ts';
import lock from '../../test/agents/package-lock.json' with { type: 'json' };
import { browserOf } from '../../test/support/gfs.ts';
import { PASSWORD } from '../../test/support/password.ts';
import { dumpHome, type Expected } from './moved.ts';

/**
 * 检查已经由 check.sh 装好的一份，像主人一样用它，结果写进一个文件。一步不成，写明原因，接着做后面的。
 * 由 pack.ts 打成一个文件，用装好的那个 Node 执行，所以不能用 Vitest。
 */
const [root = '', resultPath = '', installSeconds = ''] = process.argv.slice(2);
const here = import.meta.dirname;
const home = homeAt(join(root, 'home/.green-fruit'));
const run = promisify(execFile);
const platform = currentPlatform();

/** 结果要发给别人看，家目录和用户名都去掉。 */
const clean = (text: string) =>
  text.replaceAll(homedir(), '~').replaceAll(userInfo().username, '<用户>');

const lines: string[] = [];
let failures = 0;
const write = () => writeFile(resultPath, `${lines.join('\n')}\n`);

/** 做一步，返回它说明的几句。 */
async function step(title: string, work: () => Promise<string[]>): Promise<void> {
  const began = Date.now();
  process.stdout.write(`\n${title} … `);
  let mark = '✓';
  let details: string[];
  try {
    details = await work();
  } catch (error) {
    failures += 1;
    mark = '✗';
    const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
    details = [String((error as Error).stack ?? error), stdout, stderr]
      .join('\n')
      .trim()
      .split('\n')
      .slice(-60);
  }
  const seconds = ((Date.now() - began) / 1000).toFixed(1);
  console.log(mark);
  const shown = details.map((line) => `    ${clean(line)}`);
  for (const line of shown) console.log(line);
  lines.push(`${mark} ${title}（${seconds} 秒）`, ...shown);
  await write();
}

const gfs = async (...args: string[]) => {
  const { stdout } = await run(join(home.root, 'bin/gfs'), args, {
    timeout: 300_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
};
const owner = browserOf(home);
const signIn = async () => {
  const response = await owner.send('POST', '/api/session', {
    body: { username: 'owner', password: process.env.CHECK_PASSWORD },
  });
  assert.equal(response.statusCode, 200, response.body);
};
async function read<T>(url: string): Promise<T> {
  const response = await owner.send('GET', url);
  assert.equal(response.statusCode, 200, `${url} 回答 ${response.statusCode}：${response.body}`);
  return response.json<T>();
}

/** 命令、参数里写着这个目录的进程，不算自己和 check.sh。 */
async function processes(): Promise<string[]> {
  const { stdout } = await run('ps', ['-axww', '-o', 'pid=,command='], { maxBuffer: 2 ** 24 });
  return stdout
    .split('\n')
    .filter((line) => line.includes(home.root) && !line.includes('check.mjs'))
    .map((line) => line.trim());
}

async function canConnect(host: string, port: number): Promise<boolean> {
  const socket = connect({ host, port, timeout: 2000 });
  try {
    await Promise.race([
      once(socket, 'connect'),
      once(socket, 'timeout').then(() => Promise.reject(new Error('没有回答'))),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    socket.destroy();
  }
}

/** 这种系统用的那一个程序，照 test/agents 里写死的版本和校验值下载，放在检查的目录里。 */
/** GitHub 的机器偶尔连不上下载的地方，多试几次。内容对不对由外面核对。 */
async function download(url: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url);
      assert.ok(response.ok, `${url} 回答 ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 4) throw error;
      await sleep(attempt * 5000);
    }
  }
}

async function downloadClient(name: ClientName): Promise<string> {
  const scope = name === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex';
  const packages = lock.packages as Record<string, { resolved?: string; integrity?: string }>;
  const { resolved = '', integrity } = packages[`node_modules/${scope}-${platform}`] ?? {};
  const content = await download(resolved);
  const digest = createHash('sha512').update(content).digest('base64');
  assert.equal(`sha512-${digest}`, integrity, `${resolved} 的内容不对`);
  const directory = join(root, 'clients', name);
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}.tgz`, content);
  await run('tar', ['-xzf', `${directory}.tgz`, '-C', directory, '--strip-components', '1']);
  if (name === 'claude') return join(directory, 'claude');
  const { stdout } = await run('find', [join(directory, 'vendor'), '-path', '*/bin/codex']);
  return stdout.trim();
}

/** 用真的一家，接假的模型，从剧本做到导出。 */
async function tryClient(name: ClientName): Promise<string[]> {
  const program = await downloadClient(name);
  const { stdout: version } = await run(program, ['--version'], {
    env: { PATH: process.env.PATH, HOME: join(root, 'home') },
  });
  const client = await openClient(name, join(root, name), join(root, 'home'), {
    program,
    repository: here,
  });
  try {
    const { workId } = await makeEpisode(client, owner);
    const { name: work } = await read<Work>(`/api/works/${workId}`);
    client.startOver();
    await adaptNovel(client);
    return [
      version.trim(),
      `《${work}》从剧本做到了导出，图片送到了模型那里，没有花钱`,
      '读了一本小说，改成一集剧本，存进了 studio',
    ];
  } finally {
    client.stop();
  }
}

/** 主人看得到的内容，备份、更新前后要一样。 */
async function contents() {
  const works = await read<{ id: string; name: string }[]>('/api/works');
  const jobs = await Promise.all(works.map(({ id }) => read<unknown>(`/api/works/${id}/episodes`)));
  return { works, jobs };
}

const { stdout: product } = await run('sw_vers', ['-productVersion']).catch(() => ({ stdout: '' }));
lines.push(
  'studio 检查',
  `系统：${product ? `macOS ${product.trim()}` : release()}，${platform}`,
  `studio：${await gfs('version')}`,
  '',
  `✓ 安装（${installSeconds} 秒，包括下载）`,
);
await write();

await step('下载来的程序，系统让不让运行', async () => {
  const said: string[] = [];
  const postgres = await run('find', [home.tools, '-path', '*/bin/postgres']);
  for (const [program, flag] of [
    [process.execPath, '--version'],
    [postgres.stdout.trim(), '--version'],
    [join(home.tools, 'ffmpeg/ffmpeg'), '-version'],
    [join(home.tools, 'ffmpeg/ffprobe'), '-version'],
  ] as const) {
    const { stdout } = await run(program, [flag]);
    said.push(stdout.split('\n')[0] ?? '');
  }
  if (platform.startsWith('darwin')) {
    const { stdout } = await run('xattr', ['-r', home.root], { maxBuffer: 2 ** 26 });
    const marked = stdout.split('\n').filter((line) => line.includes('com.apple.quarantine'));
    said.push(`带着“从网上下载”记号的文件：${marked.length} 个`);
    // 关着的话，上面几个能运行说明不了别的 Mac 也能。
    const gate = await run('spctl', ['--status']).catch((error) => error as { stdout: string });
    said.push(`系统对下载来的程序的检查：${gate.stdout.trim()}`);
  }
  return said;
});

await step('听写和认声音的模型能用', async () => {
  const models = speechModelsOf(home);
  const child = await run('find', [`${home.programs}/current/`, '-name', 'ears-child.ts']);
  const sound = join(root, 'tone.wav');
  await run(join(home.tools, 'ffmpeg/ffmpeg'), [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=2', '-ar', '16000', sound],
  ]);
  const ask = { path: sound, reference: sound, spans: [{ startMs: 0, endMs: 2000 }] };
  const args = [child.stdout.trim(), '--models', models, '--ask', JSON.stringify(ask)];
  const env = { ...process.env, PATH: `${join(home.tools, 'ffmpeg')}:${process.env.PATH}` };
  const { stdout } = await run(process.execPath, args, { env });
  const heard = JSON.parse(stdout) as { words: unknown[]; alike: number };
  assert.ok(Array.isArray(heard.words));
  assert.ok(heard.alike > 0.99, '同一段声音，应该一样');
  return ['在这台电脑上能听写，也能比两段声音像不像'];
});

await step('启动，登录，打开网页和“关于”', async () => {
  const said = await gfs('start');
  await signIn();
  const page = await owner.send('GET', '/');
  assert.match(page.body, /<div id="root">/);
  const about = await read<About>('/api/about');
  assert.ok(about.licenses.includes('third-party.txt'));
  const again = await gfs('start');
  assert.match(again, /http:\/\/127\.0\.0\.1:\d+/);
  return [...said.split('\n'), `版本 ${about.version}，能打开 ${about.licenses.length} 份许可证`];
});

await step('网页只有这台电脑自己能打开', async () => {
  const { port } = readSettings(home);
  assert.ok(port);
  assert.ok(await canConnect('127.0.0.1', port));
  const others = Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter(({ internal, scopeid }) => !internal && !scopeid)
    .map(({ address }) => address);
  for (const address of others) {
    assert.equal(await canConnect(address, port), false, '从别的地址也打得开');
  }
  return [`另外 ${others.length} 个地址都连不上`];
});

await step('改成不用登录，再改回要登录', async () => {
  const { port = 0 } = readSettings(home);
  const works = async (host?: string) => (await readLocal(port, '/api/works', 10_000, host)).status;
  assert.equal(await works(), 401);
  const off = await gfs('login', 'off', '--yes');
  assert.equal(await works(), 200);
  assert.equal(await works(`evil.example:${port}`), 403, '别人的域名也读得到');
  const on = await gfs('login', 'on');
  assert.equal(await works(), 401);
  return [...off.split('\n'), ...on.split('\n')];
});

await step('接上 Claude Code', () => tryClient('claude'));

await step('写一份白模，后台画成视频', async () => {
  const works = await read<{ id: string }[]>('/api/works');
  const lists = await Promise.all(
    works.map(({ id }) => read<WorkEpisodes>(`/api/works/${id}/episodes`)),
  );
  const filled = lists.flatMap(({ episodes }) => episodes).find(({ shots }) => shots > 0);
  const { scenes } = await read<Episode>(`/api/episodes/${filled?.id}`);
  const shotId = scenes.flatMap(({ shots }) => shots)[0]?.id;
  const { segment } = await read<Shot>(`/api/shots/${shotId}`);
  const url = `/api/segments/${segment.id}/previz`;
  const cameras = segment.shots.map(
    (_, index) => `camera(${index + 1}, { look: a, angle: ${index * 60} })`,
  );
  const code = `const a = person('甲')\na.walk([0, 0.8], [1, 0])\n${cameras.join('\n')}`;
  // 上一步 agent 可能已经写过一份。
  const before = await read<SegmentPreviz>(url);
  const response = await owner.send('POST', url, {
    body: { requestId: crypto.randomUUID(), code, replaces: before.current?.id ?? null },
  });
  assert.equal(response.statusCode, 200, response.body);
  const began = Date.now();
  while (true) {
    const { current } = await read<SegmentPreviz>(url);
    assert.equal(current?.problem, '');
    if (current?.videoId) break;
    assert.ok(Date.now() - began < 180_000, '等了 3 分钟还没有画好');
    await sleep(1000);
  }
  return [`${((Date.now() - began) / 1000).toFixed(0)} 秒画好`];
});

await step('被强行结束之后，再启动就好，内容都在', async () => {
  const before = await contents();
  const pid = readState(home)?.pid;
  assert.ok(pid);
  process.kill(pid, 'SIGKILL');
  await gfs('start');
  assert.deepEqual(await contents(), before);
  return [`${before.works.length} 部作品`];
});

await step('备份，再恢复', async () => {
  const before = await contents();
  const said = await gfs('backup', join(root, 'backups'));
  const { stdout } = await run('find', [
    join(root, 'backups'),
    '-maxdepth',
    '1',
    '-name',
    'studio-*',
  ]);
  await gfs('restore', stdout.trim(), '--yes');
  await gfs('start');
  await signIn();
  assert.deepEqual(await contents(), before);
  return said.split('\n');
});

await step('更新到新的一版', async () => {
  const before = await contents();
  const old = await gfs('version');
  const { stdout } = await run('sh', [join(here, 'new/install.sh'), '--yes'], {
    timeout: 600_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const now = await gfs('version');
  assert.notEqual(now, old);
  await signIn();
  assert.deepEqual(await contents(), before);
  return [`${old} → ${now}`, ...stdout.trim().split('\n').slice(-12)];
});

await step('换电脑：别的系统上做的，下载好全部文件，不联网装上，内容一样', async () => {
  const expected = JSON.parse(
    await readFile(join(here, 'moved/expected.json'), 'utf8'),
  ) as Expected;
  const files = join(root, '拷过来的');
  await run('sh', [join(here, 'new/install.sh'), '--download', files, '--for', platform], {
    timeout: 600_000,
    maxBuffer: 2 ** 24,
  });
  const fresh = homeAt(join(root, 'moved/.green-fruit'));
  const { stdout } = await run(
    'sh',
    [join(files, 'install.sh'), '--yes', '--from-backup', join(here, 'moved/backup')],
    // 装的时候要是还去下载，就会因为连不上这个代理而不成。
    {
      env: { ...process.env, GREEN_FRUIT_HOME: fresh.root, https_proxy: 'http://127.0.0.1:9' },
      timeout: 600_000,
      maxBuffer: 2 ** 24,
    },
  );
  try {
    assert.match(stdout, /一共下载 0 MB/);
    assert.match(stdout, /服务器身份的 Bedrock：/);
    const { tables, files: media, keys } = await dumpHome(fresh);
    assert.deepEqual(Object.keys(tables), Object.keys(expected.tables));
    for (const [name, rows] of Object.entries(tables)) {
      assert.deepEqual(rows, expected.tables[name], `${name} 这张表不一样`);
    }
    assert.deepEqual(media, expected.files);
    assert.deepEqual(keys, expected.keys);
    const visitor = browserOf(fresh);
    assert.equal((await visitor.signIn('owner', PASSWORD)).statusCode, 200);
    assert.match((await visitor.send('GET', '/')).body, /<div id="root">/);
    const works = (await visitor.send('GET', '/api/works')).json<unknown[]>();
    assert.equal(works.length, expected.tables.works?.length);
    // 这种系统上也能搬走，搬走之后不再启动。
    const command = (...args: string[]) =>
      run(join(fresh.root, 'bin/gfs'), args, {
        env: { ...process.env, GREEN_FRUIT_HOME: fresh.root },
      });
    const left = await command('move', join(root, '搬走'), '--yes');
    const refused = await command('start').catch((error) => error as { stderr: string });
    assert.match(refused.stderr, /已经搬到别的电脑去了/);
    const rows = Object.values(tables).reduce((sum, { length }) => sum + length, 0);
    return [
      `在 ${expected.from} 上做的，这里是 ${platform}：${Object.keys(tables).length} 张表 ${rows} 行，${Object.keys(media).length} 个图片、视频文件，${Object.keys(keys).length} 把密钥，都一样`,
      `打开了网页，登录进去有 ${works.length} 部作品`,
      ...stdout.trim().split('\n').slice(-12),
      '再从这里搬走：',
      ...left.stdout.trim().split('\n'),
    ];
  } finally {
    await run(join(fresh.root, 'bin/gfs'), ['stop'], {
      env: { ...process.env, GREEN_FRUIT_HOME: fresh.root },
    });
  }
});

await step('接上 Codex', () => tryClient('codex'));

await step('停止，一个进程也不留', async () => {
  const said = await gfs('stop');
  // 插件的那个进程跟着对话结束，晚一点点。
  for (let waited = 0; waited < 20 && (await processes()).length > 0; waited += 1) await sleep(250);
  assert.deepEqual(await processes(), []);
  assert.match(await gfs('status').catch((error) => String(error.stdout)), /没有在运行|没有运行/);
  return said.split('\n');
});

if (failures > 0) {
  const log = await readFile(join(home.logs, 'gfs.log'), 'utf8').catch(() => '没有日志');
  lines.push('', '日志的最后一段：', ...log.trim().split('\n').slice(-60).map(clean));
}
lines.push('', failures === 0 ? '全部符合。' : `${failures} 项不符合。`);
await write();
console.log(`\n${lines.at(-1)}`);
process.exit(failures === 0 ? 0 : 1);
