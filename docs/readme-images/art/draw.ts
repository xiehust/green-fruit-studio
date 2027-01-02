import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { picture } from '../../../apps/worker/art/svg.ts';

/** 把几张 SVG 画成 JPEG，写到写明的位置。 */
export async function draw(
  pictures: { to: string; width: number; height: number; body: string; vignette?: number }[],
): Promise<void> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const { to, width, height, body, vignette = 0.34 } of pictures) {
      await page.setViewportSize({ width, height });
      const svg = picture(width, height, body, { vignette, grain: 0.1 });
      await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
      const bytes = await page.screenshot();
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, await sharp(bytes).jpeg({ quality: 94 }).toBuffer());
    }
  } finally {
    await browser.close();
  }
}
