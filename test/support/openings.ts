import { inspectImage } from '@green-fruit/media';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import type { OpeningSnapshot, Shot } from '@green-fruit/shared';
import { planPictures } from '../../apps/api/src/scene-pictures.ts';
import { makeImage } from './images.ts';
import type { Studio } from './studio.ts';

/**
 * 给一个镜头出好一张开场图，并选好它。怎样出、怎样选，在 apps/worker/test/openings.test.ts 里真的走过，这里直接写进数据库。
 * drawn 是画的时候和现在不一样的地方。返回任务和图的编号。
 */
export async function giveOpening(
  { db, media }: Studio,
  { id: shotId, work, scene }: Pick<Shot, 'id' | 'work' | 'scene'>,
  drawn: Partial<OpeningSnapshot> = {},
): Promise<{ jobId: string; mediaId: string }> {
  // 只用来看有没有接上图片机器，这里用不着。
  const { now } = await planPictures(db, {} as ModelRuntime, scene.id);
  const snapshot = now.get(shotId);
  if (!snapshot) throw new Error('这个镜头还摆不出开场图');
  const opening = { ...snapshot, ...drawn };
  const { id: userId } = await db.selectFrom('users').select('id').executeTakeFirstOrThrow();
  const bytes = await makeImage({ width: 768, height: 1344 });
  const [jobId, mediaId] = [crypto.randomUUID(), crypto.randomUUID()];
  await media.write(mediaId, bytes);
  const { contentType, width, height } = await inspectImage(bytes);
  await db
    .insertInto('media_files')
    .values({
      ...{ id: mediaId, request_id: crypto.randomUUID(), work_id: work.id },
      ...{ content_type: contentType, byte_size: bytes.length, width, height },
    })
    .execute();
  const providerId = await imageProvider(db);
  await db
    .insertInto('jobs')
    .values({
      ...{ id: jobId, request_id: crypto.randomUUID(), request_item: '开场图', work_id: work.id },
      ...{ kind: 'image', model: 'self-hosted-h3-image', model_label: '自部署 H3-Image' },
      ...{ simulated: false, image_target: 'opening', opening_shot_id: shotId },
      input: JSON.stringify({ prompt: '', opening }),
      ...{ estimated_cents: 0, cost_cents: 0, cost_state: 'settled', status: 'succeeded' },
      ...{ created_by: userId, provider_id: providerId },
    })
    .execute();
  await db
    .insertInto('job_files')
    .values({ job_id: jobId, work_id: work.id, role: 'result', position: 1, media_id: mediaId })
    .execute();
  await db
    .insertInto('picture_choices')
    .values({
      ...{ work_id: work.id, shot_id: shotId, job_id: jobId, chosen_by: userId },
      basis: JSON.stringify(opening),
    })
    .execute();
  return { jobId, mediaId };
}

/** 图片机器只能有一家。没有接过的，写一家停用的：不会被打开，也不会真的去连它。 */
async function imageProvider(db: Studio['db']): Promise<string> {
  const known = await db
    .selectFrom('providers')
    .select('id')
    .where('protocol', '=', 'self_hosted_h3_image')
    .executeTakeFirst();
  if (known) return known.id;
  const id = crypto.randomUUID();
  await db
    .insertInto('providers')
    .values({
      ...{ id, request_id: crypto.randomUUID(), save_id: crypto.randomUUID() },
      ...{ name: '以前的图片机器', protocol: 'self_hosted_h3_image', auth: 'none' },
      base_url: 'http://127.0.0.1:9',
    })
    .execute();
  await db.updateTable('providers').set({ disabled_at: new Date() }).where('id', '=', id).execute();
  return id;
}
