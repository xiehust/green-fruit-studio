import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { hasPassword, readOwner, resetPassword } from '@green-fruit/api/accounts';
import { askNewPassword, withDatabase } from './accounts.ts';
import { type Home, withData } from './home.ts';
import { isStudioLocked } from './lock.ts';
import { Problem } from './problem.ts';
import { currentVersion, isPackaged, thisProgram } from './programs.ts';
import { needsSignIn, readSettings, saveSettings } from './settings.ts';
import { type OnWait, whileStopped } from './start.ts';
import { readState, type State } from './state.ts';

/** 不用登录时，谁能用、谁能花钱。安装时和改的时候都要说。 */
export const WHO_CAN_USE =
  '这台电脑上能运行程序的人和 agent，都能用它、都能批准花钱。几个人共用的电脑，请选要登录';

/** 正在运行的那一个和设置里写的不一样，多半是手工改了设置文件。 */
function runningOtherwise(home: Home): boolean {
  if (!isStudioLocked(home)) return false;
  const signIn = readState(home)?.signIn;
  return signIn !== undefined && signIn !== needsSignIn(home);
}
const wordOf = (signIn: boolean) => (signIn ? '要登录' : '不用登录');

/** 现在是哪种，怎样改。 */
export const describeSignIn = (home: Home): string =>
  runningOtherwise(home)
    ? `正在运行的网页${wordOf(!needsSignIn(home))}，但是设置里写的是${wordOf(needsSignIn(home))}，重新启动才变：先 gfs stop，再 gfs start`
    : needsSignIn(home)
      ? '网页要登录。只有你自己用这台电脑的，可以改成不用登录：gfs login off'
      : `网页不用登录：${WHO_CAN_USE}：gfs login on`;

interface SwitchOptions {
  confirm(question: string): Promise<boolean>;
  say?: (text: string) => void;
  onWait?: OnWait;
}

/**
 * 改成要登录，或者不用登录。用的一直是同一个账号，作品和记录不变。原来在运行的会停一下再启动。本来就是这样的
 * 返回 null；设置已经是了、正在运行的还不是，照样重新启动。
 */
export async function switchSignIn(
  home: Home,
  signIn: boolean,
  { confirm, say = console.log, onWait }: SwitchOptions,
): Promise<{ state: State | null } | null> {
  if (needsSignIn(home) === signIn && !runningOtherwise(home)) {
    // 本来没有选过的，这就算选了，以后更新不再说可以改。
    saveSettings(home, { ...readSettings(home), signIn });
    return null;
  }
  const { owner, others, isReady } = await withDatabase(home, async (db) => {
    const owner = await readOwner(db).catch(() => {
      throw new Problem('没有还在用的管理员账号，改不了');
    });
    const others = await db
      .selectFrom('users')
      .select(['username', 'role'])
      .where('id', '!=', owner.id)
      .where('disabled_at', 'is', null)
      .orderBy('created_at')
      .execute();
    return { owner, others, isReady: await hasPassword(db, owner.id) };
  });
  if (signIn) {
    // 先设好密码再改，中途停下也不会登录不了。
    if (!isReady) {
      say(`给账号 ${owner.username} 设一个登录用的密码。`);
      const password = await askNewPassword();
      await withDatabase(home, (db) => resetPassword(db, owner.username, password));
    }
  } else {
    say(
      [
        `改了之后，打开网页就能用，都算是 ${owner.username}。作品、记录和密码都不变，随时能改回来。`,
        ...(others.length > 0
          ? [
              `别的账号（${others.map(({ username }) => username).join('、')}）留着，改回要登录才能再用`,
            ]
          : []),
        ...(others.some(({ role }) => role === 'admin')
          ? [
              `${owner.username} 不是你平时用的话，先不要改：用平时的账号登录，在“成员”里停用它，再执行 gfs login off，就都算是你平时用的那个`,
            ]
          : []),
        `${WHO_CAN_USE}。`,
      ].join('\n'),
    );
    if (!(await confirm('要改成不用登录吗？'))) throw new Problem('没有改，照旧要登录');
  }
  const before = readSettings(home);
  const { state } = await whileStopped(
    home,
    async () => saveSettings(home, { ...readSettings(home), signIn }),
    onWait ? { onWait } : undefined,
    async () => saveSettings(home, before),
  );
  return { state };
}

/**
 * 换上另一份数据之后，要不要登录跟着它走。和现在的不一样时，换之前说清楚。data 是要换上的那一份，已经准备好。
 */
export function describeChange(home: Home, data: string): string[] {
  const next = needsSignIn(withData(home, data));
  if (!existsSync(home.settings) || needsSignIn(home) === next) return [];
  return next
    ? [
        '现在网页不用登录，那一份要登录，换过去之后用那时的用户名和密码。忘了密码执行 gfs password，要改成不用登录执行 gfs login off',
      ]
    : [`现在网页要登录，那一份不用登录，换过去之后打开就能用：${WHO_CAN_USE}：gfs login on`];
}

const HINT = '网页照旧要登录。只有你自己用这台电脑的，现在可以改成不用登录，执行：gfs login off';

/** 更新之后说一句。自己选过的不再说。 */
export const hintAfterUpdate = (home: Home): string | null =>
  readSettings(home).signIn === undefined ? HINT : null;

/** 某一版程序认不认得这个设置。更旧的不认得，照旧要登录。 */
const knowsSignIn = (home: Home, version: string) =>
  existsSync(join(home.programs, version, 'apps/cli/src/sign-in.ts'));

/**
 * 从还没有这个设置的一版更新过来时，更新的命令是旧的那一份程序在做，它不会说上面那一句，所以准备的时候先说。
 */
export function hintWhilePreparing(home: Home): string | null {
  const current = isPackaged(home) ? currentVersion(home) : null;
  if (!current || current === thisProgram(home).version || knowsSignIn(home, current)) return null;
  return hintAfterUpdate(home) && `${HINT}（更新好之后再执行）`;
}

/** 换回更旧的一版之后，它要登录，而这里可能从来没有设过密码。 */
export const hintAfterOlder = (home: Home, version: string): string | null =>
  !needsSignIn(home) && !knowsSignIn(home, version)
    ? '这一版还没有“不用登录”，打开网页要登录。没有设过密码的，先执行：gfs password'
    : null;
