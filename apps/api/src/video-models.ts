import type { Database } from '@green-fruit/db';
import {
  DEFAULT_VIDEO_MODEL_ID,
  findVideoModel,
  VIDEO_MODELS,
  type VideoModel,
  type VideoModeSpec,
  videoModelId,
} from '@green-fruit/models';
import { checkVideoModel, type ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  isSelfHosted,
  SELF_HOSTED_PROTOCOLS,
  VIDEO_MODE_LABELS,
  type VideoDefault,
  type VideoModelOption,
  type VideoModeOption,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { ApiError } from './errors.ts';

/** 作品默认的视频模型和生成方式。模型已经没有了，就按新作品的默认模型算。 */
export async function readVideoDefaults(db: Kysely<Database>, workId: string) {
  const { video_model, video_mode } = await db
    .selectFrom('works')
    .select(['video_model', 'video_mode'])
    .where('id', '=', workId)
    .executeTakeFirstOrThrow();
  const fallback = findVideoModel(DEFAULT_VIDEO_MODEL_ID) as VideoModel;
  return { videoModel: findVideoModel(video_model) ?? fallback, videoMode: video_mode };
}

/** 新建和导入的作品用哪个视频模型、哪种方式。 */
export async function readVideoDefault(db: Kysely<Database>): Promise<VideoDefault> {
  const row = await db.selectFrom('video_default').selectAll().executeTakeFirstOrThrow();
  return {
    videoModel: row.video_model,
    videoMode: row.video_mode,
    version: row.version,
    saveId: row.save_id,
  };
}

/** 全部视频模型，以及现在能不能选。自部署的要有自己的机器，没有设置过就不列出来，免得处处提醒去设置。 */
export async function readVideoModels(
  db: Kysely<Database>,
  runtime: ModelRuntime,
): Promise<VideoModelOption[]> {
  const own = await db
    .selectFrom('providers')
    .select('protocol')
    .where('protocol', 'in', SELF_HOSTED_PROTOCOLS)
    .execute();
  const listed = VIDEO_MODELS.filter(
    ({ protocol }) => !isSelfHosted(protocol) || own.some((one) => one.protocol === protocol),
  );
  return Promise.all(
    listed.map(async (model) => {
      const access = await checkVideoModel(db, runtime, model);
      const problem = 'problem' in access ? access.problem : null;
      const { minSeconds, maxSeconds, maxImages } = model.capabilities;
      return {
        id: videoModelId(model),
        label: model.label,
        simulated: model.simulated,
        protocol: model.protocol,
        minSeconds,
        maxSeconds,
        maxImages,
        resolution: model.resolution,
        modes: model.modes.map((mode) => describeMode(mode, runtime)),
        upscale: model.upscale,
        canCancel: model.canCancel,
        free: model.free,
        available: problem === null,
        problem,
      };
    }),
  );
}

/** 给人看的一种生成方式。 */
export const describeMode = (
  { mode, priceNote, waitNote }: VideoModeSpec,
  { sandAi }: ModelRuntime,
): VideoModeOption => ({
  mode,
  label: VIDEO_MODE_LABELS[mode],
  priceNote,
  waitNote,
  maxWaitHours: mode === 'batch' ? sandAi.batchHours : null,
});

/** 选模型时核对。现在不能用的不能选。 */
export async function requireVideoModel(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  id: string,
): Promise<void> {
  const model = findVideoModel(id);
  if (!model) throw new ApiError(400, 'invalid_input', '没有这个视频模型，请重新选择');
  const access = await checkVideoModel(db, runtime, model);
  if ('problem' in access) throw new ApiError(409, 'not_ready', access.problem);
}
