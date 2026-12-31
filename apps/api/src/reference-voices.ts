import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from '@green-fruit/db';
import { joinVoice, type MediaStore } from '@green-fruit/media';
import {
  REFERENCE_VOICE_MS,
  type ReferenceVoice,
  type ReferenceVoiceSource,
  type ReferenceVoices,
  type ReferenceVoiceTake,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { ApiError } from './errors.ts';
import { findVoice } from './voices.ts';

/*
 * 角色的标准音，见 ADR 0031：一段几秒的声音，只用来定音色。做好先听，主人定稿之后才用；换一段就是新的一版，用以前那一段
 * 重说的还在，标成过期。
 */

/** 这几个角色现在用着的标准音。没有定稿的不在里面。 */
export async function readApprovedVoices(
  db: Kysely<Database>,
  characterIds: readonly string[],
): Promise<Map<string, { id: string; mediaId: string }>> {
  if (characterIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('reference_voices')
    .distinctOn('character_id')
    .select(['character_id', 'id', 'media_id'])
    .where('character_id', '=', anyOf(characterIds))
    .where('approved_at', 'is not', null)
    .orderBy('character_id')
    .orderBy('approved_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return new Map(rows.map((row) => [row.character_id, { id: row.id, mediaId: row.media_id }]));
}

/** 最多列这么多句给人挑，新的在前。 */
const TAKES_LISTED = 60;

export async function readReferenceVoices(
  db: Kysely<Database>,
  characterId: string,
): Promise<ReferenceVoices> {
  const character = await findSpeaker(db, characterId);
  const rows = await db
    .selectFrom('reference_voices as voice')
    .innerJoin('media_files as media', 'media.id', 'voice.media_id')
    .select(['voice.id', 'voice.media_id', 'voice.source', 'voice.created_at', 'voice.approved_at'])
    .select('media.duration_ms')
    .where('voice.character_id', '=', characterId)
    .orderBy('voice.id', 'desc')
    .execute();
  const [latest] = rows;
  const approved = rows
    .filter(({ approved_at }) => approved_at)
    .toSorted((a, b) => Number(b.approved_at) - Number(a.approved_at))[0];
  const toVoice = (row: (typeof rows)[number]): ReferenceVoice => ({
    ...{ id: row.id, mediaId: row.media_id, durationMs: row.duration_ms ?? 0 },
    source: row.source.kind,
    createdAt: row.created_at.toISOString(),
    approvedAt: row.approved_at?.toISOString() ?? null,
  });
  const sample = await findSample(db, character.voice_id);
  return {
    characterId,
    approved: approved ? toVoice(approved) : null,
    // 定稿之后，以前做的都不用再看。
    draft: latest && !latest.approved_at ? toVoice(latest) : null,
    ...('problem' in sample
      ? { sample: null, sampleProblem: sample.problem }
      : { sample: { mediaId: sample.mediaId, durationMs: sample.durationMs }, sampleProblem: '' }),
    isVoiceChanged:
      approved?.source.kind === 'sample' && approved.source.voiceId !== character.voice_id,
    takes: await readTakes(db, characterId),
  };
}

async function findSpeaker(db: Kysely<Database>, id: string) {
  const row = await db
    .selectFrom('characters')
    .select(['id', 'work_id', 'voice_id'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这个角色');
  return row;
}

/** 选好的音色念的那一句试听，全部作品共用。 */
async function findSample(
  db: Kysely<Database>,
  voiceId: string | null,
): Promise<{ mediaId: string; durationMs: number } | { problem: string }> {
  const voice = voiceId === null ? undefined : findVoice(voiceId);
  if (!voice) return { problem: '还没有选音色' };
  if (voice.simulated) return { problem: '选的是模拟的提示音，不是说话声，不能做标准音' };
  const row = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['media.id', 'media.duration_ms'])
    .where('jobs.kind', '=', 'voice_sample')
    .where('jobs.status', '=', 'succeeded')
    .where(sql<string>`jobs.input ->> 'voiceId'`, '=', voice.id)
    .orderBy('jobs.created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row
    ? { mediaId: row.id, durationMs: row.duration_ms ?? 0 }
    : { problem: '这个音色还没有做过试听，先在“音色”那里做一次' };
}

/** 这个角色真的配音和上传的录音，每句台词最新的几条都算。 */
async function readTakes(
  db: Kysely<Database>,
  characterId: string,
  jobIds?: readonly string[],
): Promise<ReferenceVoiceTake[]> {
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('lines', 'lines.id', 'jobs.line_id')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['jobs.id', 'jobs.shot_number', 'media.id as media_id', 'media.duration_ms'])
    .select(sql<string>`jobs.input ->> 'text'`.as('text'))
    .where('jobs.kind', '=', 'speech')
    .where('jobs.status', '=', 'succeeded')
    .where('jobs.simulated', '=', false)
    .where('lines.character_id', '=', characterId)
    // 这一句后来改成别人说的，那时的配音不是他的声音。
    .where(sql<string>`jobs.input ->> 'characterId'`, '=', characterId)
    .$if(jobIds !== undefined, (query) => query.where('jobs.id', '=', anyOf(jobIds ?? [])))
    .orderBy('jobs.created_at', 'desc')
    .limit(TAKES_LISTED)
    .execute();
  return rows.map((row) => ({
    ...{ jobId: row.id, mediaId: row.media_id, durationMs: row.duration_ms ?? 0 },
    ...{ text: row.text ?? '', shotNumber: row.shot_number },
  }));
}

/** 做一段标准音，先不用，等主人听过定稿。 */
export async function makeReferenceVoice(
  { db, media }: { db: Kysely<Database>; media: MediaStore },
  {
    characterId,
    requestId,
    userId,
    source,
  }: { characterId: string; requestId: string; userId: string; source: ReferenceVoiceSource },
  signal: AbortSignal,
): Promise<void> {
  const { work_id: workId, voice_id: voiceId } = await findSpeaker(db, characterId);
  const mediaIds = await sourceFiles(db, characterId, voiceId, source);
  const directory = await media.createTemporary();
  try {
    const path = join(directory, 'reference.wav');
    const { durationMs } = await joinVoice(
      mediaIds.map((id) => media.localPath(id)),
      path,
      signal,
    );
    requireLength(durationMs);
    const mediaId = crypto.randomUUID();
    await media.write(mediaId, createReadStream(path));
    const { size } = await stat(path);
    const stored =
      source.kind === 'sample'
        ? { kind: 'sample' as const, voiceId: voiceId ?? '' }
        : { kind: 'takes' as const, jobIds: source.jobIds };
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('media_files')
        .values({
          ...{ id: mediaId, request_id: crypto.randomUUID(), work_id: workId },
          ...{ content_type: 'audio/wav', byte_size: size, duration_ms: durationMs },
        })
        .execute();
      await trx
        .insertInto('reference_voices')
        .values({
          ...{ request_id: requestId, work_id: workId, character_id: characterId },
          ...{ media_id: mediaId, source: JSON.stringify(stored), created_by: userId },
        })
        .execute();
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function sourceFiles(
  db: Kysely<Database>,
  characterId: string,
  voiceId: string | null,
  source: ReferenceVoiceSource,
): Promise<string[]> {
  if (source.kind === 'sample') {
    const sample = await findSample(db, voiceId);
    if ('problem' in sample) throw new ApiError(409, 'not_ready', sample.problem);
    return [sample.mediaId];
  }
  const takes = new Map(
    (await readTakes(db, characterId, source.jobIds)).map((take) => [take.jobId, take.mediaId]),
  );
  return source.jobIds.map((id) => {
    const mediaId = takes.get(id);
    if (mediaId) return mediaId;
    throw new ApiError(
      409,
      'not_ready',
      '选的配音里有一句已经不在了，或者不是这个角色的，请重新选',
    );
  });
}

function requireLength(durationMs: number) {
  const seconds = (ms: number) => `${Math.round(ms / 100) / 10} 秒`;
  const { min, max } = REFERENCE_VOICE_MS;
  if (durationMs === 0) throw new ApiError(409, 'not_ready', '里面听不到声音，请换一段');
  if (durationMs >= min && durationMs <= max) return;
  const hint = durationMs < min ? '再加一两句' : '少选一两句，或者换短一点的';
  throw new ApiError(
    409,
    'not_ready',
    `接起来是 ${seconds(durationMs)}，标准音要 ${seconds(min)}到 ${seconds(max)}，${hint}`,
  );
}

/** 主人听过，从现在起用这一段。再定一次同一段什么都不变。 */
export async function approveReferenceVoice(
  db: Kysely<Database>,
  { characterId, id, userId }: { characterId: string; id: string; userId: string },
): Promise<void> {
  const [latest] = await db
    .selectFrom('reference_voices')
    .select(['id', 'approved_at'])
    .where('character_id', '=', characterId)
    .orderBy('id', 'desc')
    .limit(1)
    .execute();
  if (latest?.id !== id) {
    throw new ApiError(409, 'not_ready', '别处又做了一段新的，请听过最新的再定稿');
  }
  await db
    .updateTable('reference_voices')
    .set({ approved_at: new Date(), approved_by: userId })
    .where('id', '=', id)
    .where('approved_at', 'is', null)
    .execute();
}
