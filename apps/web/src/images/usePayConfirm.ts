import {
  activityOf,
  IMAGE_TARGET_LABELS,
  type ImageGeneration,
  type Job,
} from '@green-fruit/shared';
import { useRealModelConfirm } from '../generate/useRealModelConfirm.ts';
import { formatYuan } from '../money.ts';
import { useSession } from '../session.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { unitOf } from './words.ts';

/**
 * 花钱之前要问的，一次问完：第一次用真实的模型，第一次把描述和图发给这一家，以及明知道可能白花钱的情况。点完按钮之后
 * 它马上又能点，所以上一次还没有结果时，再点一定要先问。返回要不要提交。模拟的不用问。
 *
 * 同意花钱和知道图会发给谁分开记：以前为别的模型同意过花钱的，不等于知道图会发给这一家。
 */
export function usePayConfirm({ model, budget, jobs }: ImageGeneration, workId: string) {
  const confirmReal = useRealModelConfirm(workId, budget.limitCents);
  const confirm = useConfirm();
  const { user } = useSession();
  const told = toldAbout(`images-sent-to:${model.label}:${user.id}`);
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
    if (model.free) {
      // 不花钱，只是要多等一次。
      const running = jobs.filter((job) => job.kind === 'image' && activityOf([job]) !== null);
      if (running.length === 0) return true;
      const body = `还有 ${running.length} 张没有画出来。再提交会另外排队，要多等一会儿。`;
      return confirm({ title: '再排几张吗？', body, confirm: `再${what}` });
    }
    const all = [...describePending(jobs), ...risks];
    const pay = `${all.length > 0 ? '仍然' : ''}花 ${formatYuan(cents)} ${what}`;
    const sends = told.isTold() ? null : model.uploadNote;
    const body = [...all, ...(sends ? [sends] : []), ...notes].join('');
    const agree = await confirmReal(model, { risks: body, confirm: pay });
    if (!agree) return false;
    if ((all.length > 0 || sends) && !agree.asked) {
      const title =
        all.length > 0
          ? `还要再花 ${formatYuan(cents)} ${what}吗？`
          : `第一次用 ${model.label}，把描述和图发给它吗？`;
      if (!(await confirm({ title, body, confirm: pay, paid: true }))) return false;
    }
    agree.remember();
    if (sends) told.remember();
    return true;
  };
}

/** 说过图会发给哪一家没有，每个站点各记各的。只记在这个浏览器里；浏览器不让存，就每次都说。 */
const toldAbout = (key: string) => ({
  isTold: () => {
    try {
      return localStorage.getItem(key) !== null;
    } catch {
      return false;
    }
  },
  remember: () => {
    try {
      localStorage.setItem(key, 'yes');
    } catch {
      // 下次再说一遍。
    }
  },
});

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
