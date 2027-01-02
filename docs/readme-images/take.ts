import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from '@playwright/test';
import sharp from 'sharp';
import { drawAll } from './art/all.ts';
import {
  addPreviz,
  choose,
  confirmScript,
  connectModels,
  cutFinal,
  drawPeople,
  film,
  makeSong,
  prepareShots,
  propose,
  splitScript,
} from './build.ts';
import { openStudio, until } from './studio.ts';

/**
 * 重拍 README 里的全部截图，写进 docs/images：npm run readme:images。先把界面构建好，再画图、起一套临时的 studio、从剧本做到
 * 成片，中间停下来截图，一共一两分钟。不联网，不花钱，也不碰正在用的 studio。
 */
const IMAGES = fileURLToPath(new URL('../images/', import.meta.url));
/** 存成多宽。README 里最宽显示一千像素左右，留一倍给高分屏。 */
const SAVED_WIDTH = 1920;

interface Shooting {
  name: string;
  path: string;
  /** 等看得到这几个字再拍。 */
  ready: string;
  theme?: 'dark' | 'light';
  /** 窗口多大。宽到 1600 时，agent 那一栏会自己打开。 */
  size?: [width: number, height: number];
  prepare?: (page: Page) => Promise<unknown>;
}

/** 看得到的图和字体都好了，也没有在读取。 */
const SETTLED = `document.fonts.status === 'loaded'
  && !document.querySelector('.loading')
  && [...document.images].every((one) => one.complete || one.getBoundingClientRect().top > innerHeight)`;

async function shoot(browser: Browser, url: string, shootings: Shooting[]) {
  await Promise.all(
    shootings.map(async ({ name, path, ready, theme = 'dark', size = [1536, 900], prepare }) => {
      const [width, height] = size;
      const context = await browser.newContext({
        ...{ viewport: { width, height }, deviceScaleFactor: 2, locale: 'zh-CN' },
        timezoneId: 'Asia/Shanghai',
      });
      await context.addInitScript(`localStorage.setItem('theme', '${theme}')`);
      const page = await context.newPage();
      await page.goto(`${url}${path}`);
      await page.getByText(ready).first().waitFor();
      await prepare?.(page);
      await until(`${name} 的图都好了`, () => page.evaluate<boolean>(SETTLED), 20);
      // 等视频的第一帧、画布和白模画好，按钮也过了刚出现的那一会儿。
      await page.waitForTimeout(3000);
      const png = await page.screenshot();
      const file = join(IMAGES, `${name}.webp`);
      const { size: bytes } = await sharp(png)
        .resize({ width: SAVED_WIDTH })
        .webp({ quality: 84, effort: 6 })
        .toFile(file);
      console.log(`${name}.webp  ${Math.round(bytes / 1024)} KB`);
      await context.close();
    }),
  );
}

const art = await mkdtemp(join(tmpdir(), 'gf-art-'));
const at = (name: string) => join(art, `${name}.jpg`);
await mkdir(IMAGES, { recursive: true });
await drawAll(at);
const studio = await openStudio();
const browser = await chromium.launch();
const take = (...shootings: Shooting[]) => shoot(browser, studio.url, shootings);
try {
  await connectModels(studio);
  const { workId, breakdownId } = await splitScript(studio);
  await take({
    name: 'script',
    path: `/works/${workId}/script`,
    ready: '拆成 2 场',
    theme: 'light',
  });

  const made = await confirmScript(studio, breakdownId);
  const { episodeId } = made;
  const targets = await drawPeople(studio, made, at);
  const shots = await prepareShots(studio, episodeId, targets);
  await addPreviz(studio, shots);
  for (const which of [1, 2, 3, 4, 5, 6]) await film(studio, shots, which, at, { words: '拍吧' });
  await choose(studio, shots, [1, 2, 3, 4, 5], '前五个都用第一个');
  // 第 7 个停在正在拍，第 8 个等主人批准。
  const { h3 } = studio.fakes;
  h3.state.runMs = null;
  await film(studio, shots, 7, at, { words: '接着拍第七个', waits: false });
  const approvalId = await propose(studio, shots, 8);
  const shotPath = (which: number) => `/shots/${shots[which - 1]?.shotId}`;
  await take(
    { name: 'canvas', path: `/episodes/${episodeId}`, ready: '下一步', size: [1760, 1000] },
    { name: 'shot', path: shotPath(2), ready: '候选 4' },
    {
      name: 'references',
      path: `/looks/${made.newCharacters.find(({ name }) => name === '阿梨')?.lookId}`,
      ready: '再出几套',
    },
    {
      ...{ name: 'previz', path: `${shotPath(4)}#previz`, ready: '按秒动作' },
      prepare: (page) => page.getByRole('slider', { name: /白模/ }).fill('3.4'),
    },
    { name: 'approval', path: `/approvals/${approvalId}`, ready: '批准之前什么都不会提交' },
    { name: 'models', path: '/models/video', ready: '视频供应商和模型' },
  );

  h3.state.runMs = 50;
  h3.finishRunning();
  await studio.use('withdraw_approval', { approvalId });
  await film(studio, shots, 8, at, { words: '第八个还是用自己的机器' });
  await choose(studio, shots, [6, 7, 8], '剩下的都用第一个');
  await cutFinal(studio, episodeId, await makeSong(studio, workId));
  await take(
    {
      ...{ name: 'music', path: `/works/${workId}/music`, ready: '3 号' },
      prepare: (page) => page.getByRole('button', { name: '看每一句' }).last().click(),
    },
    { name: 'final', path: `/episodes/${episodeId}/final`, ready: '片名' },
  );
  if (process.env.HOLD) {
    console.log(
      JSON.stringify({
        url: studio.url,
        workId,
        episodeId,
        shots: shots.map(({ shotId }) => shotId),
        made,
      }),
    );
    await new Promise((resolve) => process.once('SIGTERM', resolve));
  }
} finally {
  await browser.close();
  await studio.close();
  await rm(art, { recursive: true, force: true });
}
