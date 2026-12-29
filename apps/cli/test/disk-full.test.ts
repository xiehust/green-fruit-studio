import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, vi } from 'vitest';
import type { Outcome } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { overwriteFile, readIfExists } from '../src/files.ts';
import { type State, writeState } from '../src/state.ts';

const run = promisify(execFile);
vi.setConfig({ testTimeout: 120_000 });

/**
 * 在自己的空间里挂一块小磁盘，再换回平时的用户：PostgreSQL 不能用 root 运行。不用真的 root，外面看不到。
 */
const onSmallDisk = (script: string, args: string[]) =>
  run(
    'unshare',
    [
      ...['-Ur', '--mount', 'sh', '-c'],
      `mount -t tmpfs -o size=400m,mode=1777 tmpfs "$1" && shift &&
       exec unshare -U --map-user=${process.getuid?.()} --map-group=${process.getgid?.()} "$@"`,
      ...['sh', ...args.slice(0, 1), process.execPath, script, ...args.slice(1)],
    ],
    { maxBuffer: 10 * 1024 * 1024 },
  );
const isAllowed = await run('unshare', ['-Ur', '--mount', 'true']).then(
  () => true,
  () => false,
);

test.skipIf(!isAllowed)(
  '磁盘写满：说明原因，停得下来，腾出空间后已经写好的一条不少',
  async ({ template, emptyHome }) => {
    const disk = join((await emptyHome()).root, 'disk');
    await mkdir(disk);
    const { stdout } = await onSmallDisk('apps/cli/test/disk-full.ts', [disk, template, disk]);
    const result = JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Record<
      'started' | 'full' | 'stopped' | 'refused' | 'again' | 'backup' | 'ended',
      Outcome
    > & { confirmed: number; count: number; failure: string; left: number; isUntouched: boolean };
    expect(result.started.code, result.started.output).toBe(0);
    expect(result.failure).not.toBe('');
    expect(result.confirmed).toBeLessThan(200);
    expect(result.full.output).toMatch(/磁盘只剩 \d+ MB.*请腾出一些空间/s);
    expect(result.stopped.code, result.stopped.output).toBe(0);
    expect(result.left).toBe(0);
    expect([result.refused.code, result.refused.output]).toEqual([
      1,
      expect.stringContaining('磁盘快满了'),
    ]);
    expect(result.again.code, result.again.output).toBe(0);
    expect([result.confirmed, result.confirmed + 1]).toContain(result.count);
    expect([result.backup.code, result.backup.output]).toEqual([
      1,
      expect.stringContaining('磁盘空间不够做备份'),
    ]);
    expect(result.isUntouched).toBe(true);
    expect(result.ended.code).toBe(0);
  },
);

test('记不下新的状态时，在原来的位置上改写，仍然读得出来', async ({ emptyHome }) => {
  const home = await emptyHome();
  const path = join(home.root, 'state.json');
  await writeFile(path, JSON.stringify({ long: 'x'.repeat(500) }));
  overwriteFile(path, '{"a":1}\n');
  expect(JSON.parse(readIfExists(path) ?? '')).toEqual({ a: 1 });
  // 没有可以改写的旧文件时，照样报错，不能悄悄丢掉。
  expect(() => writeState({ ...home, state: '/nonexistent/state.json' }, {} as State)).toThrow();
});
