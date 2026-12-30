import { withDatabase } from './accounts.ts';
import { describeAgentMoney } from './agent-money.ts';
import { type Backup, checkBackupPlace, createBackup, refuseUnfinishedJobs } from './backup.ts';
import type { Home } from './home.ts';
import { describeLeftBehind } from './left-behind.ts';
import { markMoved } from './moved.ts';
import { Problem } from './problem.ts';
import { type OnWait, start, stop, whileLocked } from './start.ts';
import { uninterrupted } from './uninterrupted.ts';

/**
 * 换电脑，在旧的这一边做的：停下，做一份哪种电脑都能恢复的，再记下已经搬走，之后不能直接启动。拿着锁做这两步，
 * 中间谁也启动不了，所以做好的那一份里一样都不少。没有做成就照原样启动。
 */
export async function moveAway(
  home: Home,
  {
    to,
    confirm,
    say = console.log,
    onWait,
  }: {
    to?: string | undefined;
    confirm(question: string): Promise<boolean>;
    say?: (text: string) => void;
    onWait?: OnWait;
  },
): Promise<{ backup: Backup; left: string[] }> {
  // 先查好再停下，不然停了才发现做不成。
  await checkBackupPlace(home, { to });
  const left = await withDatabase(home, async (db) => {
    await refuseUnfinishedJobs(db);
    return [
      ...(await describeLeftBehind(db, home)),
      ...(await describeAgentMoney(db, '以后恢复时')),
    ];
  });
  say(
    [
      '要把 studio 搬到别的电脑上：',
      '- 停下这里的 studio，把作品、图片、视频、设置和密钥做成一份，拷过去就能用',
      '- 做好之后，这里的不会再启动，免得两边各改各的、各花各的钱。作品不删，都还留着',
      '',
    ].join('\n'),
  );
  if (!(await confirm('现在开始吗？'))) throw new Problem('没有搬，什么都没有改');
  return uninterrupted(async () => {
    const wasRunning = await stop(home, onWait ? { onWait } : {});
    try {
      const backup = await whileLocked(home, async () => {
        const made = await createBackup(home, { to, portable: 'move' });
        markMoved(home, { at: new Date().toISOString(), backup: made.path });
        return made;
      });
      return { backup, left };
    } catch (error) {
      if (wasRunning) await start(home);
      throw error;
    }
  });
}
