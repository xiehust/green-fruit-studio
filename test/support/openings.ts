import { inspectImage } from '@green-fruit/media';
import type { OpeningSnapshot, Shot } from '@green-fruit/shared';
import { makeImage } from './images.ts';
import type { Studio } from './studio.ts';

/** 以前存下的样子，比现在用得到的多：站位、姿势、照着哪一版定稿画的。 */
async function readDrawn(
  db: Studio['db'],
  { id: shotId, scene }: Pick<Shot, 'id' | 'scene'>,
): Promise<OpeningSnapshot> {
  const { aspect_ratio: aspectRatio, location_id: locationId } = await db
    .selectFrom('scenes')
    .innerJoin('works', 'works.id', 'scenes.work_id')
    .select(['works.aspect_ratio', 'scenes.location_id'])
    .where('scenes.id', '=', scene.id)
    .executeTakeFirstOrThrow();
  const { media_id: mediaId } = await db
    .selectFrom('approved_reference_images')
    .innerJoin('approved_references as approved', 'approved.id', 'approved_id')
    .select('media_id')
    .where('approved.location_id', '=', locationId)
    .where('purpose', '=', 'wide')
    .orderBy('approved.number', 'desc')
    .limit(1)
    .executeTakeFirstOrThrow();
  const cast = await db
    .selectFrom('shot_cast')
    .innerJoin('characters', 'characters.id', 'shot_cast.character_id')
    .select(['characters.id', 'characters.name', 'shot_cast.look_id'])
    .where('shot_cast.shot_id', '=', shotId)
    .orderBy('shot_cast.position')
    .execute();
  const people = cast.map(({ id, name, look_id }, index) => ({
    ...{ characterId: id, name, lookId: look_id, approvedId: '', pose: 'stand' },
    ...{ x: index * 1.4, z: 0, facing: 270, height: 1.7 },
  }));
  const crop = { x: 0, y: 0, width: 1 };
  return {
    ...{ aspectRatio, people },
    camera: { at: [0, 1.1, 5.2], aim: [0, 0.95, 0], lens: 35 },
    plate: { mediaId, side: 'front', ...{ view: null, crop } },
  };
}

/**
 * 给一个镜头放一张以前出的开场图，并选好它。现在不再出新的（ADR 0037），所以照以前存下的样子直接写进数据库。drawn 是和平常不
 * 一样的地方。返回任务和图的编号。
 */
export async function giveOpening(
  { db, media }: Studio,
  { id: shotId, work, scene }: Pick<Shot, 'id' | 'work' | 'scene'>,
  drawn: Partial<OpeningSnapshot> = {},
): Promise<{ jobId: string; mediaId: string }> {
  const opening = { ...(await readDrawn(db, { id: shotId, scene })), ...drawn };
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
