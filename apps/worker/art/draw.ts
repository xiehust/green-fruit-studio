import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';
import sharp from 'sharp';
import { PEOPLE, type PersonName, person } from './people.ts';
import { carriage, dock, rooftop, station } from './places.ts';
import { rectangle, tag, text } from './svg.ts';

/**
 * 把示例作品的插画和“模拟画面”的标记画出来，存成图片。画好的图片提交进仓库，
 * 建示例和生成视频时直接读，不用再画；只有改了插画才要执行：npm run demo:draw
 */
const DEMO = fileURLToPath(new URL('../assets/demo/', import.meta.url));
const LABEL = fileURLToPath(
  new URL('../../../packages/models/assets/simulated-label.png', import.meta.url),
);

async function render(page: Page, svg: string): Promise<Buffer> {
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
  return page.locator('svg').screenshot({ omitBackground: true });
}

/** 角落里的小标记：深色底、白字，放在什么画面上都看得清。 */
function label(): string {
  const [width, height] = [560, 84];
  return tag(
    'svg',
    { xmlns: 'http://www.w3.org/2000/svg', width, height },
    [
      rectangle(2, 2, width - 4, height - 4, '#0a0c10', {
        rx: 26,
        opacity: 0.72,
        stroke: '#ffffff',
        'stroke-opacity': 0.35,
        'stroke-width': 2,
      }),
      tag('circle', { cx: 44, cy: height / 2, r: 11, fill: '#ffc24a' }),
      text('模拟画面，没有花钱', width / 2 + 24, height / 2 + 17, 49, '#ffffff'),
    ].join(''),
  );
}

const places = { station, carriage, rooftop, dock };
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await mkdir(DEMO, { recursive: true });
  const save = async (name: string, svg: string) => {
    const bytes = await sharp(await render(page, svg))
      .jpeg({ quality: 93, mozjpeg: true, chromaSubsampling: '4:4:4' })
      .toBuffer();
    await writeFile(`${DEMO}${name}.jpg`, bytes);
    console.log(`${name}.jpg  ${Math.round(bytes.length / 1024)} KB`);
  };
  for (const [name, draw] of Object.entries(places)) await save(name, draw());
  for (const name of Object.keys(PEOPLE) as PersonName[]) {
    for (const purpose of ['front', 'side', 'face'] as const) {
      await save(`${name}-${purpose}`, person(name, purpose));
    }
  }
  await writeFile(
    LABEL,
    await sharp(await render(page, label()))
      .png()
      .toBuffer(),
  );
} finally {
  await browser.close();
}
