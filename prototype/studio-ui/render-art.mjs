// 把插画渲染成图片。用法：node render-art.mjs [sheet|all]
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { SHEETS, SHOTS } from './art.mjs';
const require = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url);
const { chromium } = require('playwright');
const here = new URL('.', import.meta.url).pathname;
mkdirSync(`${here}img`, { recursive: true });
const jobs = [];
for (let i = 1; i <= 14; i++) jobs.push([`s${i}`, SHOTS[i](540, 960), 540, 960], [`w${i}`, SHOTS[i](960, 540), 960, 540]);
jobs.push(['s2b', SHOTS[2](540, 960, { v: 1, pin: false }), 540, 960], ['s2c', SHOTS[2](540, 960, { v: 2 }), 540, 960], ['s3b', SHOTS[3](540, 960, { v: 1 }), 540, 960], ['s4b', SHOTS[4](540, 960, { v: 1 }), 540, 960]);
for (const [k, fn] of Object.entries(SHEETS)) { const wide = k.startsWith('loc'); jobs.push([k, fn(wide ? 960 : 480, wide ? 540 : 640), wide ? 960 : 480, wide ? 540 : 640]); }
const css = `<link rel="stylesheet" href="file://${here}node_modules/@fontsource-variable/noto-sans-sc/index.css">`;
const mode = process.argv[2] || 'all';
const b = await chromium.launch();
if (mode === 'sheet') {
  const pick = (process.argv[3] || '').split(',').filter(Boolean);
  const list = jobs.filter(([k]) => (pick.length ? pick.includes(k) : true));
  const html = `${css}<body style="margin:0;background:#222;display:flex;flex-wrap:wrap;gap:8px;padding:8px;font:12px sans-serif;color:#fff">${list.map(([k, s, w, h]) => `<div><div>${k}</div><div style="width:${w * (process.argv[4] || 0.42)}px;height:${h * (process.argv[4] || 0.42)}px;overflow:hidden">${s.replace(/width="\d+" height="\d+" preserve/, 'width="100%" height="100%" preserve')}</div></div>`).join('')}</body>`;
  writeFileSync(`${here}sheet.html`, html);
  const p = await b.newPage({ viewport: { width: 1640, height: 1000 } });
  await p.goto(`file://${here}sheet.html`); await p.evaluate(() => document.fonts.ready); await p.screenshot({ path: `${here}sheet.png`, fullPage: true });
} else {
  await Promise.all(Array.from({ length: 6 }, async (_, i) => {
    const p = await b.newPage({ deviceScaleFactor: 1.5 });
    for (let j = i; j < jobs.length; j += 6) {
      const [k, s, w, h] = jobs[j];
      writeFileSync(`${here}img/${k}.html`, `${css}<body style="margin:0">${s}</body>`);
      await p.setViewportSize({ width: w, height: h }); await p.goto(`file://${here}img/${k}.html`); await p.evaluate(() => document.fonts.ready);
      await p.screenshot({ path: `${here}img/${k}.jpg`, type: 'jpeg', quality: 86 });
    }
  }));
}
await b.close();
console.log('ok', jobs.length);
