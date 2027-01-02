import type { Database } from '@green-fruit/db';
import { findMusicModel, freeImageModelOf, videoModelOf } from '@green-fruit/models';
import { isMusicJob, isSelfHosted, type JobKind, type MusicJobKind } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';

interface Priced {
  kind: JobKind;
  model: { model: string; simulated: boolean };
  providerId?: string | null | undefined;
  estimatedCents: number;
}

/** 自己部署的模型只会拍视频、做声音、出图和做音乐。别的任务不管写着什么模型，都不算。 */
function freeModelOf({ kind, model }: Priced) {
  if (kind === 'image') return freeImageModelOf(model);
  if (isMusicJob(kind)) return freeMusicModelOf(kind, model);
  const video = kind === 'video' || kind === 'sound' ? videoModelOf(model) : undefined;
  return video?.free ? video : undefined;
}

/** 做歌的只做歌，做配乐的只做配乐；对歌词的要会听。 */
function freeMusicModelOf(kind: MusicJobKind, { model, simulated }: Priced['model']) {
  const music = simulated ? undefined : findMusicModel(model);
  const isRight = kind === 'song_parts' ? music?.listens : music?.makes === kind;
  return music?.free && isRight ? music : undefined;
}

/**
 * 这几个里要当作收费的：要有预算，agent 要主人批准。全部不收费的为空。见 ADR 0036。
 *
 * 不收费只有两种：模拟的，和交给主人自己机器的。后一种三样都对得上才算，少一样、不认识的都当作收费：程序的模型表里
 * 写着不收钱，交给的供应商正好是那种自部署的接口、地址由主人填了，报的价是 0。不看 agent 说什么，也不看名字像不像。
 * 数据库的 is_on_own_machine 照同样的办法再认一遍，改了这里也要改它。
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
  return real.filter((job) => {
    const own = freeModelOf(job);
    const provider = byId.get(job.providerId ?? '');
    const isOwnMachine =
      own !== undefined &&
      provider !== undefined &&
      isSelfHosted(own.protocol) &&
      provider.protocol === own.protocol &&
      Boolean(provider.base_url);
    return !isOwnMachine || job.estimatedCents !== 0;
  });
}

/** 已经提交的几个里，要当作收费的是哪几个。 */
export async function readPaid(
  db: Kysely<Database>,
  which: { ids: readonly string[] } | { requestId: string } | { approvalId: string },
): Promise<string[]> {
  const query = db
    .selectFrom('jobs')
    .select(['id', 'kind', 'model', 'simulated', 'provider_id', 'estimated_cents', 'cost_cents']);
  const rows = await ('ids' in which
    ? query.where('id', '=', sql<string>`any(${which.ids}::uuid[])`)
    : 'requestId' in which
      ? query.where('request_id', '=', which.requestId)
      : query.where('approval_id', '=', which.approvalId)
  ).execute();
  const paid = await findPaid(
    db,
    rows.map(({ id, kind, model, simulated, provider_id, estimated_cents, cost_cents }) => ({
      ...{ id, kind, model: { model, simulated }, providerId: provider_id },
      estimatedCents: Math.max(estimated_cents, cost_cents),
    })),
  );
  return paid.map(({ id }) => id);
}
