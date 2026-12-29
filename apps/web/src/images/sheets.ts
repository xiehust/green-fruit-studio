import { type SheetChoice, sheetName } from '@green-fruit/shared';

const FILES = import.meta.glob<string>('../../../../packages/models/assets/sheets/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
});

/** 底图的地址，和服务器发给模型的是同一份文件。 */
export const sheetUrl = (sheet: SheetChoice): string | undefined =>
  Object.entries(FILES).find(([path]) => path.endsWith(`/${sheetName(sheet)}.png`))?.[1];
