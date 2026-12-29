import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { afterEach, test as base, expect } from 'vitest';
import {
  NAME_PREFIX,
  OWNER_LABEL,
  ownerOf,
  removeLeftovers,
} from '../../../test/support/leftovers.ts';
import { startPostgres, usesBundled } from '../../../test/support/postgres.ts';

/** 这里测的是清理容器，用自带的数据库时没有容器。 */
const test = base.skipIf(usesBundled);

const run = promisify(execFile);
const IMAGE = 'postgres:18.7-alpine3.25';

/** 只记自己建的，结束时按编号删。 */
let created: string[] = [];
let children: ChildProcess[] = [];
afterEach(async () => {
  // 用例中途失败时也要结束，否则它还在运行，留下的容器就一直清不掉。
  for (const child of children) child.kill('SIGKILL');
  children = [];
  for (const id of created) await run('docker', ['rm', '--force', '--volumes', id]).catch(() => {});
  created = [];
});

/** 只建不启动，很快。 */
async function create(name: string, labels: Record<string, string> = {}): Promise<string> {
  const { stdout } = await run('docker', [
    ...['create', '--name', name],
    ...Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]),
    IMAGE,
  ]);
  created.push(stdout.trim());
  return name;
}
const newName = () => `${NAME_PREFIX}${randomBytes(4).toString('hex')}`;
const exists = async (name: string) =>
  (await run('docker', ['ps', '--all', '--quiet', '--filter', `name=^${name}$`])).stdout !== '';

/** 一个已经结束的进程的编号。 */
async function finishedPid(): Promise<number> {
  const child = spawn(process.execPath, ['--eval', '']);
  await once(child, 'close');
  return child.pid as number;
}

test('测试进程被强行结束后留下的容器，下次启动时清掉；还在运行的测试的不动', async () => {
  const script = `
    import { startPostgres } from './test/support/postgres.ts';
    const { connection } = await startPostgres();
    console.log('容器：' + connection.container);
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script]);
  children.push(child);
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  await expect.poll(() => output, { timeout: 60_000 }).toMatch(/容器：.*\n/);
  const name = /容器：(\S+)/.exec(output)?.[1] ?? '';
  const { stdout } = await run('docker', [
    'ps',
    '--quiet',
    '--no-trunc',
    '--filter',
    `name=^${name}$`,
  ]);
  created.push(stdout.trim());

  expect(await removeLeftovers()).not.toContain(name);
  expect(await exists(name)).toBe(true);

  const closed = once(child, 'close');
  child.kill('SIGKILL');
  await closed;
  expect(await exists(name)).toBe(true);
  // 下一次测试启动时就清掉，不用另外执行什么。
  const next = await startPostgres();
  await next.stop();
  expect(await exists(name)).toBe(false);
}, 90_000);

test('拿不准的都不动：没有标签、名字不对、标签看不懂、在别的机器上建的', async () => {
  const dead = (await ownerOf(await finishedPid())) ?? '';
  const [boot, ...rest] = dead.split(' ');
  const kept = await Promise.all([
    create(newName()),
    create(newName(), { other: dead }),
    // 名字里有这几个字，但不是测试建的。
    create(`x-${newName()}`, { [OWNER_LABEL]: dead }),
    create(`${newName()}-db`, { [OWNER_LABEL]: dead }),
    create(newName(), { [OWNER_LABEL]: '' }),
    create(newName(), { [OWNER_LABEL]: dead.replace(/\d+$/, '') }),
    create(newName(), { [OWNER_LABEL]: dead.replace(/\d+$/, '-1') }),
    // 另一次开机，或者另一个进程空间，查不到进程号不代表已经结束。
    create(newName(), { [OWNER_LABEL]: [boot?.replace(/^./, 'z'), ...rest].join(' ') }),
    create(newName(), { [OWNER_LABEL]: dead.replace('pid:[', 'pid:[9') }),
    // 正在运行的，包括这个测试自己。
    create(newName(), { [OWNER_LABEL]: (await ownerOf(process.pid)) ?? '' }),
    create(newName(), { [OWNER_LABEL]: (await ownerOf(1)) ?? '' }),
  ]);
  const leftover = await create(newName(), { [OWNER_LABEL]: dead });
  const removed = await removeLeftovers();
  expect(removed).toContain(leftover);
  for (const name of kept) expect([name, await exists(name)]).toEqual([name, true]);
});
