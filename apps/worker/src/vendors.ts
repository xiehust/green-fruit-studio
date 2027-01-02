import type { Database } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import { type VendorIdentity, type VideoVendor, videoModelOf } from '@green-fruit/models';
import { openImageVendor } from '@green-fruit/models/images';
import { openMinimaxSpeech } from '@green-fruit/models/minimax';
import { type ModelRuntime, openMusicVendor, openVideoVendor } from '@green-fruit/models/sand-ai';
import {
  createSimulatedImageVendor,
  createSimulatedSpeechVendor,
  createSimulatedVideoVendor,
  type SimulatedOptions,
} from '@green-fruit/models/simulated';
import type { Kysely } from 'kysely';
import type { Context, OpenVideo } from './context.ts';

const nameOf = ({ model, simulated }: VendorIdentity) => `${simulated ? '模拟 ' : ''}${model}`;

/**
 * 找到任务自己的供应商。不能发给别的：模拟的任务发给真实的，会真的花钱，却记成模拟。
 * 找不到时返回原因。
 */
export function pickVendor<Vendor extends VendorIdentity>(
  vendors: readonly Vendor[],
  job: VendorIdentity,
): Vendor | { problem: string } {
  const vendor = vendors.find(
    ({ model, simulated }) => model === job.model && simulated === job.simulated,
  );
  if (vendor) return vendor;
  return {
    problem: `这个任务要用 ${nameOf(job)}，现在接的是 ${vendors.map(nameOf).join('、')}`,
  };
}

/** 只用这几个供应商，不读取保存的密钥。用于测试和建示例。 */
export const onlyVendors =
  (...vendors: VideoVendor[]): OpenVideo =>
  async (job) =>
    pickVendor(vendors, job);

/** 能用的全部供应商。真实的每次都重新读取密钥，所以换了密钥马上生效，不用重新启动。 */
export function createVendors(
  { db, media, stepMs }: SimulatedOptions & { db: Kysely<Database>; media: MediaStore },
  runtime: ModelRuntime,
): Pick<Context, 'openVideo' | 'openImage' | 'openSpeech' | 'openMusic' | 'retryMs' | 'runtime'> {
  const options = { db, media, stepMs };
  return {
    openVideo: async (job) => {
      if (!job.simulated) return openVideoVendor(db, media, runtime, job);
      const model = videoModelOf(job);
      if (!model) return { problem: `没有 ${nameOf(job)} 这个模型了` };
      return createSimulatedVideoVendor(options, model, job.video_mode ?? 'realtime');
    },
    openImage: async (job) =>
      job.simulated
        ? createSimulatedImageVendor(options, job.model)
        : openImageVendor(db, runtime, job),
    openSpeech: async (job) =>
      job.simulated ? createSimulatedSpeechVendor(options) : openMinimaxSpeech(db, runtime, job),
    openMusic: (job) => openMusicVendor(db, runtime, job),
    runtime,
    retryMs: Math.min(2000, stepMs),
  };
}
