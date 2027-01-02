import type { Database } from '@green-fruit/db';
import { isSelfHosted } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { freeModelOf } from './transitions.ts';

interface Priced {
  model: { model: string; simulated: boolean };
  providerId?: string | null | undefined;
  estimatedCents: number;
}

/**
 * 这几个里要当作收费的：要有预算，agent 要主人批准。全部不收费的为空。见 ADR 0036。
 *
 * 不收费只有两种：模拟的，和交给主人自己机器的。后一种三样都对得上才算，少一样、不认识的都当作收费：程序的模型表里
 * 写着不收钱，交给的供应商正好是那种自部署的接口、地址由主人填了，报的价是 0。不看 agent 说什么，也不看名字像不像。
 *
 * 要照着它放行时，传提交用的同一个事务，和 isLocked：看过之后、写进去之前，机器的设置不会变。
 */
export async function findPaid<Job extends Priced>(
  db: Kysely<Database>,
  jobs: readonly Job[],
  { isLocked = false } = {},
): Promise<Job[]> {
  const real = jobs.filter(({ model }) => !model.simulated);
  const ids = [...new Set(real.flatMap(({ providerId }) => providerId ?? []))];
  if (ids.length === 0) return real;
  const providers = await db
    .selectFrom('providers')
    .select(['id', 'protocol', 'base_url'])
    .where('id', '=', sql<string>`any(${ids}::uuid[])`)
    .orderBy('id')
    .$if(isLocked, (query) => query.forShare())
    .execute();
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  return real.filter(({ model, providerId, estimatedCents }) => {
    const own = freeModelOf(model);
    const provider = byId.get(providerId ?? '');
    const isOwnMachine =
      own !== undefined &&
      provider !== undefined &&
      isSelfHosted(own.protocol) &&
      provider.protocol === own.protocol &&
      Boolean(provider.base_url);
    return !isOwnMachine || estimatedCents !== 0;
  });
}

/** 已经提交的几个里，要当作收费的是哪几个。 */
export async function readPaid(
  db: Kysely<Database>,
  which: { ids: readonly string[] } | { requestId: string } | { approvalId: string },
): Promise<string[]> {
  const query = db
    .selectFrom('jobs')
    .select(['id', 'model', 'simulated', 'provider_id', 'estimated_cents', 'cost_cents']);
  const rows = await ('ids' in which
    ? query.where('id', '=', sql<string>`any(${which.ids}::uuid[])`)
    : 'requestId' in which
      ? query.where('request_id', '=', which.requestId)
      : query.where('approval_id', '=', which.approvalId)
  ).execute();
  const paid = await findPaid(
    db,
    rows.map(({ id, model, simulated, provider_id, estimated_cents, cost_cents }) => ({
      ...{ id, model: { model, simulated }, providerId: provider_id },
      estimatedCents: Math.max(estimated_cents, cost_cents),
    })),
  );
  return paid.map(({ id }) => id);
}
