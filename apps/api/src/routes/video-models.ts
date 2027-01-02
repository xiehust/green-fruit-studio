import type { Database } from '@green-fruit/db';
import {
  findImageModel,
  findMusicModel,
  findVideoModel,
  MachineOffError,
  RejectedError,
} from '@green-fruit/models';
import {
  checkImageMachine,
  checkMusicMachine,
  checkReady,
  findKit,
  type ModelRuntime,
  openVideoKey,
} from '@green-fruit/models/sand-ai';
import {
  isSelfHosted,
  type MachineStatus,
  type VideoDefault,
  type VideoModelOption,
  videoDefaultChangesSchema,
  videoModelSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { ApiError } from '../errors.ts';
import { readVideoDefault, readVideoModels, requireVideoModel } from '../video-models.ts';

/** 自己部署的视频、图片或音乐模型，以及怎样看它的机器能不能用。 */
function findOwnModel(id: string) {
  const image = findImageModel(id);
  if (isSelfHosted(image?.protocol ?? null)) {
    return { protocol: 'self_hosted_h3_image' as const, check: checkImageMachine };
  }
  const music = findMusicModel(id);
  if (music && isSelfHosted(music.protocol)) {
    return {
      protocol: music.protocol,
      check: (...[runtime, machine]: Parameters<typeof checkImageMachine>) =>
        checkMusicMachine(runtime, machine, music),
    };
  }
  const video = findVideoModel(id);
  const kit = video && findKit(video.model);
  if (!kit || !isSelfHosted(video.protocol)) return null;
  return {
    protocol: video.protocol,
    check: (...[runtime, machine]: Parameters<typeof checkImageMachine>) =>
      checkReady(runtime, machine, kit),
  };
}

/** 看哪个模型的机器。以前的页面不带，那时只有 MAGI-2。 */
const machineQuerySchema = z.object({ model: videoModelSchema.default('self-hosted-magi-2') });

/** 能选哪些视频模型，以及新作品默认用哪个。 */
export function videoModelRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  // 登录的人都能看，里面没有密钥的内容。
  app.get('/api/video-models', async (): Promise<VideoModelOption[]> => {
    return readVideoModels(db, runtime);
  });
  // 自己部署的机器平时可能关着，提交之前先看看。登录的人都能看，只说能不能用，不说地址。
  app.get('/api/video-models/self-hosted/status', async (request): Promise<MachineStatus> => {
    const { model: id } = machineQuerySchema.parse(request.query);
    const own = findOwnModel(id);
    if (!own) throw new ApiError(400, 'invalid_input', '这不是自己部署的模型');
    const provider = await db
      .selectFrom('providers')
      .selectAll()
      .where('protocol', '=', own.protocol)
      .where('disabled_at', 'is', null)
      .executeTakeFirst();
    const opened = provider && openVideoKey(provider, runtime);
    // 没有设置、停用了、密钥不对的，选模型的地方已经写明。
    if (!opened || 'problem' in opened) return { problem: null, waits: false };
    const { name, base_url: baseUrl } = provider;
    const machine = { name, baseUrl: baseUrl ?? '', key: opened.key };
    try {
      await own.check(runtime, machine);
      return { problem: null, waits: false };
    } catch (error) {
      if (error instanceof MachineOffError) return { problem: error.message, waits: true };
      if (error instanceof RejectedError) return { problem: error.message, waits: false };
      throw error;
    }
  });
  // 只影响以后新建和导入的作品。选了真实的也不会马上花钱，每部作品第一次生成之前仍会先问。
  app.patch(
    '/api/video-default',
    { config: { adminOnly: true } },
    async (request): Promise<VideoDefault> => {
      const { version, saveId, ...changes } = videoDefaultChangesSchema.parse(request.body);
      if (changes.videoModel) await requireVideoModel(db, runtime, changes.videoModel);
      const { numUpdatedRows } = await db
        .updateTable('video_default')
        .set({ video_model: changes.videoModel, video_mode: changes.videoMode, save_id: saveId })
        .set((eb) => ({ version: eb('version', '+', 1) }))
        .where('version', '=', version)
        .executeTakeFirst();
      const latest = await readVideoDefault(db);
      if (numUpdatedRows > 0n) return latest;
      const message = '新作品的默认视频模型刚被别人改过，你的修改还没有保存';
      throw new ApiError(409, 'version_conflict', message, { latest });
    },
  );
}
