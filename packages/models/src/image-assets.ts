import { readFile } from 'node:fs/promises';

/** 读程序自带的底图或画风图。name 是 sheetAsset 和 styleAsset 给出的，存在任务里。 */
export async function readImageAsset(name: string): Promise<Buffer> {
  if (!/^(sheets|styles)\/[a-z-]+\.(png|jpg)$/.test(name)) throw new Error(`没有底图 ${name}`);
  return readFile(new URL(`../assets/${name}`, import.meta.url));
}
