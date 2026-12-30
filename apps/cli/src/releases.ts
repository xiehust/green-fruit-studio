import { z } from 'zod';
import type { Download } from './download.ts';
import { messageOf, Problem } from './problem.ts';
import { PLATFORMS, type Platform } from './tools.ts';

const REPOSITORY = 'https://github.com/xiehust/green-fruit-studio';
const LATEST = `${REPOSITORY}/releases/latest/download/latest.json`;
const TIMEOUT_MS = 30_000;

/** 打标签发布的那一版，文件放在哪里。 */
export const assetUrl = (tag: string, file: string) =>
  `${REPOSITORY}/releases/download/${tag}/${file}`;

const assetSchema = z.object({
  // 只从这个仓库的发布里下载。先整理成标准的写法再比，里面的 .. 才不会指到别的仓库。
  url: z
    .string()
    .refine((url) => URL.parse(url)?.href.startsWith(`${REPOSITORY}/releases/download/`)),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive(),
});
/** 每次发布都带着的 latest.json。以后加内容只能加可选的：旧的程序也要读得懂。 */
const latestSchema = z.object({
  version: z.string().regex(/^\w[\w.-]*$/),
  files: z.partialRecord(z.enum(PLATFORMS), assetSchema),
});
export type Latest = z.infer<typeof latestSchema>;

/** GitHub 上最新发布的一版。草稿和还没有发布的看不到。 */
export async function readLatest(): Promise<Latest> {
  let response: Response;
  try {
    response = await fetch(LATEST, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    // GitHub 会跳到放文件的地方，不能跳到没有加密的地址。
    if (!response.url.startsWith('https://')) throw new Error('网站跳到了没有加密的地址');
    if (response.ok) return latestSchema.parse(await response.json());
  } catch (error) {
    throw new Problem(
      `查不到有没有新版：${error instanceof z.ZodError || error instanceof SyntaxError ? '网站给的内容不对，可能是网络要先登录，或者被拦下了' : messageOf(error)}。连不上 GitHub 时，可以在别的电脑上打开 ${REPOSITORY}/releases，下载这台机器用的安装包和 .sha256，放在同一个目录，再执行 gfs update 加上安装包`,
      { cause: error },
    );
  }
  throw new Problem(
    response.status === 404
      ? `还没有发布过，见 ${REPOSITORY}/releases`
      : `查不到有没有新版：GitHub 回答 ${response.status}，过一会儿再试`,
  );
}

/** 版本号开头是提交的时间，例如 2026.12.29-0347，早晚直接比得出来。认不出的都不算新。 */
export function isNewer(version: string, than: string): boolean {
  const stamp = /^\d{4}\.\d\d\.\d\d-\d{4}(?=-)/;
  const [next, now] = [stamp.exec(version)?.[0], stamp.exec(than)?.[0]];
  return next !== undefined && now !== undefined && next > now;
}

export function packageFor({ version, files }: Latest, platform: Platform): Download {
  const file = files[platform];
  if (!file) throw new Problem(`${version} 没有给 ${platform} 用的安装包`);
  return file;
}
