import {
  activityOf,
  IMAGE_TARGET_LABELS,
  type ImageGeneration,
  type Job,
} from '@green-fruit/shared';
import { useRealModelConfirm } from '../generate/useRealModelConfirm.ts';
import { formatYuan } from '../money.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { unitOf } from './words.ts';

/**
 * 花钱之前要问的，一次问完：第一次用真实的模型，以及明知道可能白花钱的情况。点完按钮之后它马上又能点，
 * 所以上一次还没有结果时，再点一定要先问。返回要不要提交。模拟的不用问。
 */
export function usePayConfirm({ model, budget, jobs }: ImageGeneration, workId: string) {
  const confirmReal = useRealModelConfirm(workId, budget.limitCents);
  const confirm = useConfirm();
  return async ({
    cents,
    what,
    notes = [],
    risks = [],
  }: {
    cents: number;
    /** 做什么，例如“出图”。 */
    what: string;
    /** 第一次问时一起说明的，平时不用为它再问。 */
    notes?: readonly string[];
    /** 另外要提醒的，有就要问。 */
    risks?: readonly string[];
  }): Promise<boolean> => {
    if (model.simulated) return true;
    const all = [...describePending(jobs), ...risks];
    const pay = `${all.length > 0 ? '仍然' : ''}花 ${formatYuan(cents)} ${what}`;
    const body = [...all, ...notes].join('');
    const agree = await confirmReal(model, { risks: body, confirm: pay });
    if (!agree) return false;
    if (all.length > 0 && !agree.asked) {
      const title = `还要再花 ${formatYuan(cents)} ${what}吗？`;
      if (!(await confirm({ title, body, confirm: pay, paid: true }))) return false;
    }
    agree.remember();
    return true;
  };
}

/** 这个造型或地点真实的图，还没有结果、不知道结果，或者付了钱还没有保存下来的。 */
function describePending(jobs: readonly Job[]): string[] {
  const images = jobs.filter((job) => job.kind === 'image' && !job.simulated);
  const count = (matches: readonly Job[]) =>
    Object.entries(Object.groupBy(matches, ({ imageTarget }) => imageTarget ?? 'wide'))
      .map(([target, own]) => {
        const key = target as keyof typeof IMAGE_TARGET_LABELS;
        return `${own.length} ${unitOf(key)}${IMAGE_TARGET_LABELS[key]}`;
      })
      .join('、');
  const running = images.filter((job) => activityOf([job]) !== null);
  const unknown = images.filter(({ status, isBusy }) => status === 'unknown' && !isBusy);
  const busy = images.filter(({ isBusy }) => isBusy);
  const unsaved = images.filter(({ status }) => status === 'download_failed');
  return [
    ...(running.length > 0
      ? [`上次的 ${count(running)}还没有出来，出好就会显示在下面，可以先等等。`]
      : []),
    ...(unknown.length > 0
      ? [`有 ${count(unknown)}不知道出成没有，供应商可能已经收了钱，请先处理它。`]
      : []),
    ...(busy.length > 0
      ? [`有 ${count(busy)}因为供应商太忙没有出成，不确定有没有扣费，还停着等你决定。`]
      : []),
    ...(unsaved.length > 0
      ? [`有 ${count(unsaved)}已经付了钱，只是没有保存下来，重新保存就不用再花钱。`]
      : []),
  ];
}
