import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** 程序自带的底图或画风图。name 是 sheetAsset 和 styleAsset 给出的，存在任务里。 */
export function imageAssetPath(name: string): string {
  if (!/^(sheets|styles)\/[a-z-]+\.(png|jpg)$/.test(name)) throw new Error(`没有底图 ${name}`);
  return fileURLToPath(new URL(`../assets/${name}`, import.meta.url));
}
export const readImageAsset = async (name: string): Promise<Buffer> =>
  readFile(imageAssetPath(name));
