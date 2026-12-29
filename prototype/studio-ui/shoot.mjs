// 用法：node shoot.mjs 页面名[,页面名]  → out/<页面名>.png
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url);
const { chromium } = require('playwright');
const here = new URL('.', import.meta.url).pathname;
mkdirSync(`${here}out`, { recursive: true });
export const PAGES = {
  canvas: async () => (await import('./page-canvas.mjs')).canvasPage(),
  'canvas-light': async () => (await import('./page-canvas.mjs')).canvasPage('light'),
  script: async () => (await import('./page-script.mjs')).scriptPage(),
  cast: async () => (await import('./page-cast.mjs')).castPage(),
  shots: async () => (await import('./page-shots.mjs')).shotsPage(),
  final: async () => (await import('./page-final.mjs')).finalPage(),
  models: async () => (await import('./page-models.mjs')).modelsPage(),
  home: async () => (await import('./page-home.mjs')).homePage(),
};
export const HEAD = `<meta charset="utf-8"><link rel="stylesheet" href="node_modules/@fontsource-variable/inter/index.css"><link rel="stylesheet" href="node_modules/@fontsource-variable/noto-sans-sc/index.css"><link rel="stylesheet" href="styles.css"><style>body{margin:0}</style>`;
if (process.argv[1].endsWith('shoot.mjs')) {
  const names = (process.argv[2] || Object.keys(PAGES).join(',')).split(','), scale = Number(process.argv[3] || 2);
  const b = await chromium.launch();
  await Promise.all(names.map(async (n) => {
    writeFileSync(`${here}${n}.html`, `<!doctype html>${HEAD}<title>${n}</title>${await PAGES[n]()}`);
    const p = await b.newPage({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: scale });
    p.on('pageerror', (e) => console.log(n, e.message)); p.on('requestfailed', (r) => console.log(n, '缺文件', r.url()));
    await p.goto(`file://${here}${n}.html`); await p.evaluate(() => document.fonts.ready);
    // 找出被裁掉或溢出的文字
    const over = await p.evaluate(() => [...document.querySelectorAll('.app *')].filter((e) => e.children.length === 0 && e.textContent.trim() && !e.closest('.cut,.cut2,svg') && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent.trim().slice(0, 30)).slice(0, 12));
    if (over.length) console.log(n, '可能溢出：', over.join(' | '));
    await p.screenshot({ path: `${here}out/${n}.png` });
  }));
  await b.close(); console.log('ok', names.join(' '));
}
