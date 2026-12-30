import { z } from 'zod';
import type { SpendingByMode } from './jobs.ts';
import type { AspectRatio, StyleType } from './works.ts';

/** 一次归档或者取回几部。重复发没有关系。 */
export const archiveSchema = z.strictObject({
  workIds: z.array(z.uuid()).min(1, '请选择作品').max(500, '一次最多选 500 部'),
});
export type ArchiveInput = z.input<typeof archiveSchema>;

/**
 * 归档之后多久之内取回来，和没有归档过一样：没交出去的接着交，额度接着用。过了就不再自动花钱，要主人重新点、重新
 * 给，和余额不足停下的一样。
 */
export const ARCHIVE_KEEPS_HOURS = 24;

/** 归档的作品里还没有完的事。只算真实的，模拟的不花钱。 */
export interface Unsettled {
  /** 已经交出去、还没有结果的，做完照常收回来、照常扣费。 */
  sent: number;
  /** 还没有交出去的，归档期间不交，也就不花钱。取回来就接着交。 */
  unsent: number;
  /** 其中接着交要花多少。 */
  unsentCents: number;
  /** 状态不明、没有下载好、一直查不到，或者停下之后要主人确认的。 */
  waiting: number;
  /** 上面这些一共占用或花了多少。用自己机器的不收钱，算 0。 */
  cents: number;
  /** agent 提的、等主人批准的。 */
  approvals: number;
  /** 给了 agent 额度。 */
  hasAllowance: boolean;
  /** 正在导出几份。 */
  exports: number;
}

export interface Archived {
  /** 什么时候归档的。 */
  at: string;
  unsettled: Unsettled;
}

export interface ArchivedWork {
  id: string;
  name: string;
  aspectRatio: AspectRatio;
  styleType: StyleType;
  coverId: string | null;
  episodes: number;
  shots: number;
  spending: SpendingByMode;
  archived: Archived;
}

/** 已经删掉的作品，只留下名字和花了多少。 */
export interface DeletedWork {
  id: string;
  name: string;
  deletedAt: string;
  spending: SpendingByMode;
}

export interface ArchivedWorks {
  /** 最近归档的在前。 */
  works: ArchivedWork[];
  /** 最近删掉的在前。 */
  deleted: DeletedWork[];
}

/** 取回来之后，和归档之前哪里不一样了。 */
export interface Restored {
  /** 取回来的，已经不在归档里的不算。 */
  works: { id: string; name: string }[];
  /** 没交出去的真实任务，现在接着交的有几个，要花多少。 */
  resumed: number;
  resumedCents: number;
  /** 归档太久，没有再交、取消掉的真实任务。 */
  cancelled: number;
  /** 归档太久，收回了几笔给 agent 的额度。 */
  endedAllowances: number;
}

const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;

/** 归档超过一天了，取回来和没有归档过不一样。 */
export const isLongArchived = (at: string, now: number): boolean =>
  now - Date.parse(at) > ARCHIVE_KEEPS_HOURS * 60 * 60 * 1000;

const charge = (cents: number) => (cents > 0 ? `（照常扣费，约 ${yuan(cents)}）` : '');

/**
 * 归档之后还有什么在做，取回来会怎样，一句一件。网页和 agent 用同一份说法。没有就是空的。isOld 是归档超过一天了，见
 * isLongArchived。
 */
export function describeUnsettled(
  { sent, unsent, unsentCents, waiting, cents, approvals, hasAllowance, exports }: Unsettled,
  { isOld = false }: { isOld?: boolean } = {},
): string[] {
  const lines = [
    sent > 0 && `${sent} 个生成已经交出去了，做完照常收回来`,
    unsent > 0 &&
      (isOld
        ? `${unsent} 个生成还没有交出去，归档超过一天了，取回来就取消，不花钱`
        : `${unsent} 个生成还没有交出去，先不交，一天之内取回来会接着交${charge(unsentCents)}，过了一天就取消`),
    waiting > 0 && `${waiting} 个生成要你处理，在“生成记录”里`,
    cents > 0 && `一共占着 ${yuan(cents)}`,
    approvals > 0 && `${approvals} 份等你批准的，不能再批准`,
    hasAllowance && `给 agent 的额度停用了${isOld ? '，取回来要重新给' : ''}`,
    exports > 0 && `${exports} 份导出会做完`,
  ];
  return lines.filter((line) => line !== false);
}

/** 几部加在一起。 */
export const addUnsettled = (all: readonly Unsettled[]): Unsettled =>
  all.reduce(
    (sum, one) => ({
      sent: sum.sent + one.sent,
      unsent: sum.unsent + one.unsent,
      unsentCents: sum.unsentCents + one.unsentCents,
      waiting: sum.waiting + one.waiting,
      cents: sum.cents + one.cents,
      approvals: sum.approvals + one.approvals,
      hasAllowance: sum.hasAllowance || one.hasAllowance,
      exports: sum.exports + one.exports,
    }),
    {
      ...{ sent: 0, unsent: 0, unsentCents: 0, waiting: 0, cents: 0 },
      ...{ approvals: 0, hasAllowance: false, exports: 0 },
    },
  );

/** 取回来之后要知道的：接着交的、取消的和收回的。都没有时是空的。 */
export function describeRestored({
  resumed,
  resumedCents,
  cancelled,
  endedAllowances,
}: Restored): string[] {
  const late = [
    cancelled > 0 && `没交出去的 ${cancelled} 个生成取消了，没有花钱，要的话重新生成`,
    endedAllowances > 0 && '给 agent 的额度收回了，要的话重新给',
  ].filter((line) => line !== false);
  return [
    ...(resumed > 0 ? [`没交出去的 ${resumed} 个生成接着交${charge(resumedCents)}`] : []),
    ...(late.length > 0 ? [`归档超过一天，${late.join('；')}`] : []),
  ];
}

// ---- 删除 ----

/** 删之前给主人看的。 */
export interface WorkContents {
  id: string;
  name: string;
  episodes: number;
  shots: number;
  characters: number;
  locations: number;
  /** 生成好的视频，包括没有选用的。 */
  videos: number;
  /** 全部图片、视频和声音，一共几个，多大。 */
  files: number;
  bytes: number;
  spending: SpendingByMode;
  /** 还没有交出去的，删掉就不做了，不花钱。 */
  unsent: number;
  /** 现在为什么不能删，一句一件。空的就能删。 */
  blocked: string[];
}

/**
 * 打的名称对不对。连着的几个空白当成一个：网页上只显示得出一个，照着打的人不知道原来有几个。
 */
export const isSameWorkName = (typed: string, name: string): boolean => {
  const plain = (text: string) => text.trim().replace(/\s+/g, ' ');
  return plain(typed) === plain(name);
};

/** 要把作品的名称打一遍。 */
export const workDeletionSchema = z.strictObject({ name: z.string().max(1000) });
export type WorkDeletion = z.input<typeof workDeletionSchema>;
