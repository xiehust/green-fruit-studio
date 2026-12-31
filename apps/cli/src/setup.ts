import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { migrateToLatest } from '@green-fruit/db';
import { ensureAccount, refuseLeftovers, withKysely } from './accounts.ts';
import { replaceFile } from './files.ts';
import { type Home, withData } from './home.ts';
import { describeImported, importFrom } from './import.ts';
import { lockStudio } from './lock.ts';
import { refuseIfMoved } from './moved.ts';
import { checkSocketPath, createCluster, withPostgres } from './postgres.ts';
import { Problem } from './problem.ts';
import { isPackaged, switchToThisProgram } from './programs.ts';
import { restoreFresh } from './restore.ts';
import { ensureSecrets, needsSignIn, OPTIONS_TEMPLATE, wantsSpeechModels } from './settings.ts';
import { ensureFfmpeg, ensureNode, ensurePostgres, ensureSpeechModels } from './tools.ts';

export interface SetupOptions {
  /** 已经下载好的文件放在哪里，有就不用联网。 */
  files?: string | undefined;
  /** 不用一个个问。 */
  yes: boolean;
  username?: string | undefined;
  /** 打开网页要登录。 */
  withLogin?: boolean;
  /** 不建新的数据，从这个旧的代码目录搬过来，见 import.ts。 */
  fromDocker?: string | undefined;
  /** 不建新的数据，用这份备份里的。换电脑时用。 */
  fromBackup?: string | undefined;
  /** 旧的里面少了文件、密钥解不开，也照样搬。 */
  ignoreMissing?: boolean;
}

export async function askYes(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question(`${question}[y/N] `);
  terminal.close();
  return /^y/i.test(answer.trim());
}

export function refuseRoot(uid = process.getuid?.()): void {
  if (uid !== 0) return;
  throw new Problem(
    '请不要用 root 或 sudo 执行。数据库程序不允许用 root 运行，而且 studio 只要放在自己的家目录里，不需要管理员权限。请换成平时用的账号',
  );
}

/**
 * 目录是空的、还没有，或者本来就是我们建的，才往里面放东西。
 */
export function claimHome(home: Home): void {
  checkSocketPath(home);
  if (existsSync(home.root) && !existsSync(home.marker) && readdirSync(home.root).length > 0) {
    throw new Problem(
      `${home.root} 里已经有别的东西，不像是 studio 的。请换一个目录，例如 export GREEN_FRUIT_HOME="$HOME/green-fruit"`,
    );
  }
  mkdirSync(home.root, { recursive: true });
  // 里面有作品和密钥，别的用户不能看。
  chmodSync(home.root, 0o700);
  writeFileSync(home.marker, '这个目录是 studio 建的。data 里是你的作品和密钥，不要删。\n');
}

/**
 * 装好要用的程序，建好数据库和第一个账号。每一步都先看是不是已经做好了，所以中途停下之后再执行一次会接着
 * 做，缺了什么时也用它补。
 */
export async function setUp(
  home: Home,
  {
    files,
    yes,
    username,
    withLogin = false,
    fromDocker,
    fromBackup,
    ignoreMissing = false,
  }: SetupOptions,
): Promise<void> {
  refuseRoot();
  claimHome(home);
  const lock = lockStudio(home);
  if (!lock) throw new Problem('studio 正在运行。请先执行 gfs stop');
  try {
    if (fromDocker !== undefined || fromBackup !== undefined) refuseIfMoved(home);
    await refuseLeftovers(home);
    await ensureTools(home, { files, yes });
    if (fromDocker !== undefined) {
      console.log(
        describeImported(await importFrom(home, fromDocker, { ignoreMissing })).join('\n'),
      );
    } else if (fromBackup !== undefined) {
      if (withLogin && !needsSignIn(withData(home, fromBackup))) {
        throw new Problem(
          '这份备份里网页不用登录，和 --with-login 对不上，没有装。请去掉 --with-login 再装，装好之后执行 gfs login on 改成要登录',
        );
      }
      console.log((await restoreFresh(home, fromBackup)).join('\n'));
    } else {
      await createData(home, { username, withLogin });
    }
    if (isPackaged(home)) await switchToThisProgram(home);
    await rm(home.downloads, { recursive: true, force: true });
    // install.sh 用它记着正在安装，免得两个窗口同时装。
    await rm(join(home.root, 'installing'), { recursive: true, force: true });
  } finally {
    lock.release();
  }
}

/** 安装和更新时最多等这么久，平常一两分钟就好。没有下完的，启动之后在旁边接着下。 */
const SPEECH_WITHIN_MS = 10 * 60_000;

/** 这一版程序要用的 Node、PostgreSQL、FFmpeg 和听写的模型，缺了就下载。 */
export async function ensureTools(
  home: Home,
  { files, yes }: Pick<SetupOptions, 'files' | 'yes'>,
): Promise<void> {
  // 装好的程序用自己的一份 Node；直接从仓库运行时，用的就是现在这个。
  if (isPackaged(home)) await ensureNode(home, { offline: files });
  await ensurePostgres(home, { offline: files });
  await ensureFfmpeg(home, {
    offline: files,
    confirm: async (question) => yes || askYes(question),
  });
  // 直接从仓库运行的不下载，那是开发时用的。
  if (isPackaged(home) && wantsSpeechModels(home)) {
    await ensureSpeechModels(home, {
      offline: files,
      signal: AbortSignal.timeout(SPEECH_WITHIN_MS),
    });
  }
}

async function createData(
  home: Home,
  account: { username: string | undefined; withLogin: boolean },
): Promise<void> {
  mkdirSync(home.data, { recursive: true, mode: 0o700 });
  ensureSecrets(home);
  if (!existsSync(home.options)) {
    // 安装时写了不要的，以后也不要。
    const isRefused = process.env.SPEECH_MODELS === 'none';
    const options = OPTIONS_TEMPLATE;
    replaceFile(
      home.options,
      isRefused ? options.replace('# SPEECH_MODELS=none', 'SPEECH_MODELS=none') : options,
    );
  }
  mkdirSync(home.media, { recursive: true, mode: 0o700 });
  if (!existsSync(home.database)) console.log('建数据库');
  await createCluster(home);
  await withPostgres(home, {}, (config) =>
    withKysely(config, async (db) => {
      await migrateToLatest(db);
      await ensureAccount(home, db, account);
    }),
  );
}
