import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Database } from '@green-fruit/db';
import { type MediaStore, runFfmpeg } from '@green-fruit/media';
import type { AspectRatio, Scenario, VendorClue, VideoMode } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { DEFAULT_VIDEO_MODEL_ID, findVideoModel, SPEECH_MODEL } from './registry.ts';
import { estimateSpeechMs } from './schedule.ts';
import type { SpeechVendor } from './speech.ts';
import {
  checkMaterials,
  LinkExpiredError,
  RejectedError,
  type VideoModel,
  type VideoStatus,
  type VideoVendor,
} from './video.ts';

const HOUR_MS = 60 * 60_000;
const LABEL_IMAGE = fileURLToPath(new URL('../assets/simulated-label.png', import.meta.url));

/** 画面的短边和长边。768P 官方没有写明具体像素，按短边 768 取偶数。 */
const SIDES: Record<string, [number, number]> = { '768P': [768, 1366], '1080p': [1080, 1920] };

const BACKGROUNDS = ['0x24303a', '0x3a2a24', '0x2a3a28', '0x352640', '0x3a3520', '0x1f3a3a'];

/** “排队很久”是平时的多少倍。 */
const LONG_QUEUE_STEPS = 20;
/** 后台任务进程自动重试下载的次数比它少，所以会先变成“下载失败”，等人手动重试。 */
const BROKEN_DOWNLOADS = 3;

interface VideoPayload {
  /** 早期的记录没有，都是 MiniMax H3。 */
  model?: string;
  jobId: string;
  prompt: string;
  durationSeconds: number;
  aspectRatio: AspectRatio;
  images: string[];
  audio: string | null;
}

export interface SimulatedOptions {
  db: Kysely<Database>;
  media: MediaStore;
  /** 排队和生成各要多久。 */
  stepMs: number;
}

const DEFAULT_MODEL = findVideoModel(DEFAULT_VIDEO_MODEL_ID) as VideoModel;

/**
 * 模拟的视频供应商：按官方文档的规则接收、排队、生成和返回，不联网，也不花钱。
 * 收到的请求记在 simulated_requests 里，和真的供应商一样，不受我们的进程重启影响。
 */
export function createSimulatedVideoVendor(
  { db, media, stepMs }: SimulatedOptions,
  { model, label, capabilities, canCancel, resolution }: VideoModel = DEFAULT_MODEL,
  mode: VideoMode = 'realtime',
): VideoVendor {
  const find = async (id: string) => {
    const row = await db
      .selectFrom('simulated_requests')
      .selectAll()
      .select(sql<number>`extract(epoch from clock_timestamp() - received_at) * 1000`.as('age_ms'))
      .where('id', '=', id)
      .where('kind', '=', 'video')
      .executeTakeFirst();
    return row && { ...row, payload: row.payload as VideoPayload, age_ms: Number(row.age_ms) };
  };
  const findByJob = (jobId: string) =>
    db
      .selectFrom('simulated_requests')
      .select('id')
      .where('kind', '=', 'video')
      .where(sql<string>`payload->>'jobId'`, '=', jobId)
      .executeTakeFirst();
  const queueMs = (scenario: Scenario) =>
    scenario === 'long_queue' ? stepMs * LONG_QUEUE_STEPS : stepMs;

  return {
    model,
    simulated: true,
    pollIntervalMs: Math.min(2000, stepMs),
    ...(mode === 'batch' ? { account: 'simulated', repeatable: { forMs: HOUR_MS } } : {}),

    async submit({ scenario, files, ...request }) {
      const problems = checkMaterials(label, capabilities, files);
      const { durationSeconds, prompt } = request;
      if (
        !Number.isInteger(durationSeconds) ||
        durationSeconds < capabilities.minSeconds ||
        durationSeconds > capabilities.maxSeconds ||
        prompt.length > capabilities.maxPromptLength
      ) {
        problems.push('时长或提示词长度不符合要求');
      }
      if (problems.length > 0) throw new RejectedError(`参数错误（2013）：${problems.join('；')}`);

      // 批量和真的一样：同一个任务重复提交只算一次。
      const expiry = mode === 'batch' ? { expiresAt: new Date(Date.now() + 72 * HOUR_MS) } : {};
      const before = mode === 'batch' && (await findByJob(request.jobId));
      if (before) return { providerJobId: before.id, ...expiry };

      const id = `sim-${randomUUID()}`;
      const of = (role: string) => files.filter((file) => file.role === role);
      const payload: VideoPayload = {
        ...request,
        model,
        images: of('reference_image').map((file) => file.mediaId),
        audio: of('reference_audio')[0]?.mediaId ?? null,
      };
      await receive(db, { id, kind: 'video', scenario: scenario as Scenario, payload });
      if (scenario === 'submit_timeout') await neverAnswer(stepMs);
      return { providerJobId: id, ...expiry };
    },

    async query(id): Promise<VideoStatus> {
      const request = await find(id);
      if (!request) return { status: 'not_found' };
      const { queries } = await db
        .updateTable('simulated_requests')
        .set((eb) => ({ queries: eb('queries', '+', 1) }))
        .where('id', '=', id)
        .returning('queries')
        .executeTakeFirstOrThrow();
      if (request.cancelled_at) return { status: 'cancelled' };
      if (request.scenario === 'query_errors' && queries <= 3) {
        throw new Error('模拟供应商暂时没有回应（503）');
      }
      const queued = queueMs(request.scenario);
      if (request.age_ms < queued) return { status: 'queued' };
      if (request.age_ms < queued + stepMs) return { status: 'running' };
      if (request.scenario === 'failed') {
        return { status: 'failed', reason: '模拟供应商生成失败（1000）' };
      }
      if (request.scenario === 'moderation') {
        return { status: 'failed', reason: '内容审核不通过：输出涉敏（1027）' };
      }
      return {
        status: 'succeeded',
        // 每次查询都给新的链接。
        resultUrl: `simulated://${id}/${queries}`,
        usage: {
          seconds: request.payload.durationSeconds,
          images: request.payload.images.length,
        },
      };
    },

    async cancel(id) {
      if (!canCancel) throw new RejectedError(`${label} 提交之后不能取消`);
      const request = await find(id);
      if (!request || request.age_ms >= queueMs(request.scenario)) {
        throw new RejectedError('已经开始生成，不能取消');
      }
      await db
        .updateTable('simulated_requests')
        .set({ cancelled_at: new Date() })
        .where('id', '=', id)
        .where('cancelled_at', 'is', null)
        .execute();
    },

    async download(resultUrl, signal) {
      const request = await find(new URL(resultUrl).host);
      if (!request) throw new LinkExpiredError('链接无效');
      const { downloads } = await db
        .updateTable('simulated_requests')
        .set((eb) => ({ downloads: eb('downloads', '+', 1) }))
        .where('id', '=', request.id)
        .returning('downloads')
        .executeTakeFirstOrThrow();
      if (request.scenario === 'link_expired' && downloads === 1) {
        throw new LinkExpiredError('链接已经过期（403）');
      }
      if (request.scenario === 'download_broken' && downloads <= BROKEN_DOWNLOADS) {
        throw new Error('模拟供应商的下载地址连不上');
      }
      const slowMs = request.scenario === 'slow_download' ? stepMs : 0;
      // 断开时没有报错，也没有说总大小，只有检查内容才能发现。
      const truncated = request.scenario === 'download_truncated' && downloads === 1;
      const { path, size, remove } = await renderVideo(request.payload, resolution, media, signal);
      const end = truncated ? Math.floor(size * 0.45) : size - 1;
      return {
        content: Readable.from(readFileSlowly(path, end, slowMs, remove, signal)),
        // “通不过检查”：内容是完整的，只是供应商说的大小不对。
        bytes: truncated ? null : request.scenario === 'check_fails' ? size + 1 : size,
      };
    },
  };
}

/** 模拟的配音：真实时长、能听到声音，但只是起伏的单音，不是说话。 */
export function createSimulatedSpeechVendor({ db, media, stepMs }: SimulatedOptions): SpeechVendor {
  return {
    model: SPEECH_MODEL.model,
    simulated: true,
    async synthesize({ jobId, text, voiceId, scenario }) {
      const id = `sim-${randomUUID()}`;
      const payload = { jobId, text, voiceId };
      await receive(db, { id, kind: 'speech', scenario: scenario as Scenario, payload });
      if (scenario === 'submit_timeout') await neverAnswer(stepMs);
      await sleep(stepMs / 2);
      if (scenario === 'failed') throw new RejectedError('模拟供应商合成失败（1000）');
      if (scenario === 'moderation') {
        throw new RejectedError('内容审核不通过：输入涉敏（1026）');
      }
      return {
        audio: await renderSpeech(text, voiceId, media),
        characters: SPEECH_MODEL.characters(text),
        // “通不过检查”：内容是完整的，只是供应商说的时长不对。
        durationMs: estimateSpeechMs(text) + (scenario === 'check_fails' ? 2000 : 0),
      };
    },
  };
}

/**
 * 模拟供应商在这段时间里收到的视频请求，用来帮人找回没有记下编号的任务。
 * 和真的供应商一样，只有编号、时间和参数，没有提示词。
 */
export async function listSimulatedVideos(
  db: Kysely<Database>,
  { model, from, to }: { model: string; from: Date; to: Date },
): Promise<VendorClue[]> {
  const rows = await db
    .selectFrom('simulated_requests')
    .select(['id', 'received_at', 'payload'])
    .where('kind', '=', 'video')
    .where(sql<string>`coalesce(payload->>'model', ${DEFAULT_MODEL.model})`, '=', model)
    .where('received_at', '>=', from)
    .where('received_at', '<=', to)
    .orderBy('received_at')
    .limit(50)
    .execute();
  return rows.map((row) => {
    const { durationSeconds, aspectRatio } = row.payload as VideoPayload;
    return {
      providerJobId: row.id,
      receivedAt: row.received_at.toISOString(),
      durationSeconds,
      aspectRatio,
    };
  });
}

async function receive(
  db: Kysely<Database>,
  request: { id: string; kind: 'video' | 'speech'; scenario: Scenario; payload: object },
) {
  await db
    .insertInto('simulated_requests')
    .values({ ...request, payload: JSON.stringify(request.payload) })
    .execute();
}

/** 已经收到，但一直不回答，直到我们这边不再等。 */
async function neverAnswer(stepMs: number): Promise<never> {
  await sleep(stepMs * 3);
  throw new Error('等待供应商回答超时');
}

/** 深色背景上放第一张参考图和“模拟画面”的字样，底部有进度块，声音就是送来的整段配音。 */
async function renderVideo(
  { jobId, durationSeconds, aspectRatio, images, audio }: VideoPayload,
  resolution: string,
  media: MediaStore,
  signal: AbortSignal,
): Promise<{ path: string; size: number; remove: () => Promise<void> }> {
  const [short, long] = SIDES[resolution] ?? [768, 1366];
  const [width, height] = aspectRatio === '16:9' ? [long, short] : [short, long];
  const local = (id: string) => ['-protocol_whitelist', 'file', '-i', media.localPath(id)];
  const picture = images[0];
  // 每个任务一种底色，并排比较时分得清。
  const background = BACKGROUNDS[Number.parseInt(jobId.slice(-6), 16) % BACKGROUNDS.length];
  const inputs = [
    ...[
      '-f',
      'lavfi',
      '-i',
      `color=c=${background}:s=${width}x${height}:r=24:d=${durationSeconds}`,
    ],
    ...['-f', 'lavfi', '-i', `color=c=0xf2c14e:s=48x16:r=24:d=${durationSeconds}`],
    ...['-i', LABEL_IMAGE],
    ...(audio ? local(audio) : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono']),
    ...(picture ? local(picture) : []),
  ];
  const label = Math.round(Math.min(width, height) * 0.6);
  const filters = [
    `[2:v]scale=${label}:-2[label]`,
    ...(picture
      ? [
          `[4:v]scale=${Math.round(width * 0.8)}:${Math.round(height * 0.6)}:force_original_aspect_ratio=decrease[picture]`,
          '[0:v][picture]overlay=(W-w)/2:H*0.3[scene]',
        ]
      : ['[0:v]null[scene]']),
    '[scene][label]overlay=(W-w)/2:H*0.06[labelled]',
    `[labelled][1:v]overlay=x='(W-w)*t/${durationSeconds}':y=H-40,format=yuv420p[out]`,
  ];
  const directory = await media.createTemporary();
  const remove = () => rm(directory, { recursive: true, force: true });
  try {
    const path = join(directory, 'video.mp4');
    await runFfmpeg(
      [
        ...inputs,
        ...['-filter_complex', filters.join(';'), '-map', '[out]', '-map', '3:a'],
        ...['-t', String(durationSeconds), '-c:v', 'libx264', '-preset', 'veryfast'],
        ...['-c:a', 'aac', '-ac', '2', '-movflags', '+faststart'],
      ],
      path,
      signal,
    );
    return { path, size: (await stat(path)).size, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}

async function* readFileSlowly(
  path: string,
  end: number,
  slowMs: number,
  remove: () => Promise<void>,
  signal: AbortSignal,
): AsyncGenerator<Buffer> {
  try {
    for await (const chunk of createReadStream(path, { end, highWaterMark: 32 * 1024 })) {
      yield chunk as Buffer;
      if (slowMs > 0) await sleep(slowMs, undefined, { signal });
    }
  } finally {
    await remove();
  }
}

async function renderSpeech(text: string, voiceId: string, media: MediaStore): Promise<Buffer> {
  // 每个音色一个音高，听得出是谁。
  const pitch = 140 + ([...voiceId].reduce((sum, one) => sum + one.charCodeAt(0), 0) % 12) * 22;
  const duration = estimateSpeechMs(text) / 1000;
  const directory = await media.createTemporary();
  try {
    const path = join(directory, 'speech.wav');
    await runFfmpeg(
      [
        ...['-f', 'lavfi', '-i', `sine=frequency=${pitch}:sample_rate=48000:duration=${duration}`],
        ...['-af', 'tremolo=f=4.5:d=0.9,volume=3', '-ac', '1', '-c:a', 'pcm_s16le'],
      ],
      path,
    );
    return await readFile(path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
