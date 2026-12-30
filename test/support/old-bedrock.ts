import { sql } from 'kysely';
import { makeImage } from './images.ts';
import type { Studio } from './studio.ts';

/**
 * 以前能用 Bedrock 出图时留下的数据，照那时的写法。那些代码已经去掉，所以直接写库。
 *
 * 任务里存过的模型名称，全部在这里，是从 git 历史的 packages/models/src/image.ts 抄来的：前三种是 23f2048 起的写法，
 * 后三种是 3cd1aaf 起的。主人的数据里两种都可能有，不要自己编。
 */
export const OLD_LABELS = [
  'Stability Control Structure',
  'Stability Style Guide',
  'Stability Search and Recolor',
  'Stability 图片服务（Control Structure）',
  'Stability 图片服务（Style Guide）',
  'Stability 图片服务（Search and Recolor）',
] as const;
/** 去哪里核对账单。 */
export const OLD_BILL = 'https://console.aws.amazon.com/billing/home';

const WRITTEN = {
  ...{ description: 'young woman', layout: 'character sheet', finish: '', avoid: 'belt' },
  ...{ notes: [], sheet: { figure: 'woman', outfit: 'top', hair: 'long' }, picked: false },
  manual: true,
  source: { appearance: '', description: '', style: { type: 'anime', description: '' } },
};
const INPUT = {
  ...{ title: '阿栀 · 校服 · 三视图', operation: 'sheet', written: WRITTEN, note: null },
  ...{ recolored: [], prompt: 'young woman', avoid: 'belt', seed: 7, scenario: 'success' },
  ...{ base: { asset: 'sheets/woman-top-long.png' }, basis: '底图：女，上衣和长裤，长发' },
  ...{ strength: 0.6, stylePreset: null, aspectRatio: null, search: null },
};

/**
 * 选着 Bedrock，一张出好的、每种名称一张排着的、一张太忙停下的，还有一张在等整理英文。返回各个任务的编号，排着的和
 * OLD_LABELS 的先后一样。
 */
export async function addOldBedrock(
  { db, media, pool }: Studio,
  { workId, lookId }: { workId: string; lookId: string },
) {
  const { rows } = await pool.query<{ provider: string; model: string; owner: string }>(`
    with provider as (
      insert into providers (id, request_id, name, protocol, auth, region, save_id)
      values (uuidv7(), uuidv7(), '我的 AWS', 'bedrock', 'aws', 'us-east-1', uuidv7()) returning id
    ), model as (
      insert into text_models (id, request_id, provider_id, name, sees_images, save_id)
      select uuidv7(), uuidv7(), id, 'claude', false, uuidv7() from provider returning id
    )
    select provider.id as provider, model.id as model, (select id from users limit 1) as owner
    from provider, model`);
  const { provider = '', model = '', owner = '' } = rows[0] ?? {};
  await pool.query(
    `update purpose_models set provider_id = $1, image_model = 'bedrock:stability'
     where purpose in ('look_image', 'location_image')`,
    [provider],
  );
  const add = async (values: Record<string, unknown>) => {
    const id = crypto.randomUUID();
    const row = {
      ...{ id, request_id: crypto.randomUUID(), request_item: '1', work_id: workId },
      ...{ look_id: lookId, created_by: owner, simulated: false, kind: 'image' },
      ...{ model: 'us.stability.stable-image-control-structure-v1:0', model_label: OLD_LABELS[0] },
      ...{ provider_id: provider, image_target: 'sheet', input: JSON.stringify(INPUT) },
      ...{ estimated_cents: 56, cost_cents: 56, cost_state: 'reserved', status: 'queued' },
      ...values,
    };
    await sql`insert into jobs ${sql`(${sql.join(Object.keys(row).map((name) => sql.ref(name)))})`}
      values (${sql.join(Object.values(row))})`.execute(db);
    return id;
  };
  const done = await add({ status: 'succeeded', cost_state: 'settled' });
  const mediaId = crypto.randomUUID();
  const bytes = await makeImage({ width: 1800, height: 1200 });
  await media.write(mediaId, bytes);
  await pool.query(
    `insert into media_files (id, request_id, work_id, content_type, byte_size, width, height)
     values ($1, uuidv7(), $2, 'image/png', $3, 1800, 1200)`,
    [mediaId, workId, bytes.length],
  );
  await pool.query(
    `insert into job_files (job_id, work_id, role, position, media_id)
     values ($1, $2, 'result', 1, $3)`,
    [done, workId, mediaId],
  );
  const queued: string[] = [];
  for (const label of OLD_LABELS) queued.push(await add({ model_label: label }));
  const busy = await add({
    ...{ status: 'unknown', busy_refusals: 3, cost_cents: 168, problem: '供应商太忙' },
  });
  const writing = await add({
    ...{ kind: 'image_prompt', image_target: null, provider_id: null, text_model_id: model },
    ...{ model: 'claude', model_label: '我的 AWS · claude', input: JSON.stringify(INPUT) },
  });
  const waiting = await add({ prompt_job_id: writing });
  return { done, queued, busy, writing, waiting };
}
