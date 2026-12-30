import {
  type Archived,
  addUnsettled,
  describeRestored,
  describeUnsettled,
  type Restored,
} from '@green-fruit/shared';
import { api } from '../api.ts';

/** 归档好的几部，和各自还有什么没完。 */
export type JustArchived = { id: string; name: string; archived: Archived }[];

export const archiveWorks = async (workIds: readonly string[]): Promise<JustArchived> =>
  (await api<{ works: JustArchived }>('POST', '/api/works/archive', { body: { workIds } })).works;

export const restoreWorks = (workIds: readonly string[]): Promise<Restored> =>
  api('POST', '/api/works/restore', { body: { workIds } });

/** 名字太多时只写前两个。 */
export const namesOf = (works: readonly { name: string }[]): string => {
  const shown = works.slice(0, 2).map(({ name }) => `“${name}”`);
  return works.length > 2 ? `${shown.join('、')}等 ${works.length} 部` : shown.join('和');
};

export const describeLeft = (works: JustArchived): string =>
  describeUnsettled(addUnsettled(works.map(({ archived }) => archived.unsettled))).join('；');

/** 取回来之后说一声。和归档之前不一样的也写明。 */
export const describeBack = (restored: Restored): string =>
  [
    restored.works.length > 0 ? `取回来了：${namesOf(restored.works)}` : '已经不在归档里了',
    ...describeRestored(restored),
  ].join('。');
