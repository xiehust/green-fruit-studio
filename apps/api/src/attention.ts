import type { Database } from '@green-fruit/db';
import { isStuck } from '@green-fruit/jobs';
import { ATTENTION_STATUSES, type Attention } from '@green-fruit/shared';
import type { Selectable } from 'kysely';

type Row = Pick<
  Selectable<Database['jobs']>,
  'status' | 'attempts' | 'overdue_at' | 'unreachable_since' | 'provider_status' | 'confirm_reasons'
>;

/**
 * 任务为什么要人处理，不用处理时为 null。暂停和一直查不到结果的，后台还在查，所以状态仍是“供应商
 * 处理中”，但不处理就不会有结果，还占着预算。
 */
export function attentionOf(job: Row): Attention | null {
  if (job.status === 'unknown') return 'unknown';
  if (ATTENTION_STATUSES.includes(job.status)) return 'undelivered';
  if (isStuck(job)) return 'stuck';
  if (job.confirm_reasons !== null) return 'confirm';
  // 还在排队的也可能停着，例如余额不足时交不上去。
  return ['queued', 'submitted'].includes(job.status) && job.provider_status === 'paused'
    ? 'paused'
    : null;
}

export const needsPerson = (job: Row): boolean => attentionOf(job) !== null;
