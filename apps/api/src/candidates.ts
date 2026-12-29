import type { Database } from '@green-fruit/db';
import {
  type ComparedSegment,
  compareSegments,
  type DetectedChange,
  type Origin,
  type SegmentSnapshot,
  type SpeechInput,
  type VideoInput,
  type VideoModel,
  videoModelOf,
  withoutSettled,
} from '@green-fruit/models';
import {
  CAMERA_MOVE_LABELS,
  type Candidate,
  type Selection,
  SHOT_SIZE_LABELS,
  SHOT_TEXT_FIELDS,
  SHOT_TEXT_LABELS,
  STYLE_TYPE_LABELS,
  seconds,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { readAcceptances, readSelections, toFreshness } from './freshness.ts';
import type { SegmentContent } from './segments.ts';
import { voiceName } from './takes.ts';

/** 一个生成段的全部视频候选，各自和现在的内容比较，以及选用了哪个。 */
export async function readCandidates(
  db: Kysely<Database>,
  segmentId: string,
  content: SegmentContent,
): Promise<{
  candidates: Candidate[];
  selection: Selection | null;
  /** 每个候选的改动，包括不给人看的部分，确认时存下来。 */
  detected: Map<string, DetectedChange[]>;
}> {
  const detected = new Map<string, DetectedChange[]>();
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select([
      'jobs.id',
      'jobs.input',
      'jobs.model',
      'jobs.model_label',
      'jobs.video_mode',
      'jobs.simulated',
      'jobs.cost_cents',
      'jobs.created_at',
      'media.id as media_id',
      'media.content_type',
      'media.duration_ms',
    ])
    .where('jobs.kind', '=', 'video')
    .where('jobs.status', '=', 'succeeded')
    .where('jobs.segment_id', '=', segmentId)
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();
  const selection = (await readSelections(db, 'segment_id', [segmentId])).get(segmentId) ?? null;
  if (rows.length === 0) return { candidates: [], selection, detected };

  const inputs = new Map(rows.map((row) => [row.id, row.input as VideoInput]));
  const snapshots = [...inputs.values()].map((input) => input.snapshot);
  const origins = await readOrigins(db, snapshots);
  const voices = await readVoices(db, snapshots);
  const acceptances = await readAcceptances(db, [...inputs.keys()]);
  const { snapshot, location, looks } = content;
  // 会带上哪几张参考图因模型而异，所以按候选自己的模型比较。只换模型不算过期。
  const nowFor = (model: VideoModel): ComparedSegment => ({
    segment: snapshot,
    location,
    looks,
    imageIds: imagesOf(model.prepare(snapshot).request.materials),
    speech: content.speech,
  });

  const candidates = rows.map((row): Candidate => {
    const { snapshot: then, request } = inputs.get(row.id) as VideoInput;
    const before: ComparedSegment = {
      segment: then,
      location: origins.get(then.location.approvedId) ?? UNKNOWN,
      looks: new Map(
        then.characters.flatMap(({ characterId, look }) =>
          look ? [[characterId, origins.get(look.approvedId) ?? UNKNOWN]] : [],
        ),
      ),
      imageIds: new Set(request.imageIds),
      speech: new Map(
        then.shots.flatMap((shot) =>
          shot.lines.flatMap(({ id, speech, durationMs }) => {
            const voice = voices.get(speech?.jobId ?? '') ?? '';
            return speech
              ? [[id, { voice, take: { jobId: speech.jobId, voice, durationMs, usable: true } }]]
              : [];
          }),
        ),
      ),
    };
    const model = videoModelOf(row);
    const now = nowFor(model ?? content.videoModel);
    const changes = compareSegments(before, now);
    detected.set(row.id, changes);
    return {
      jobId: row.id,
      modelLabel: row.model_label,
      mode: row.video_mode ?? 'realtime',
      upscale: model?.upscale ?? null,
      result: {
        mediaId: row.media_id,
        contentType: row.content_type,
        durationMs: row.duration_ms ?? 0,
      },
      aspectRatio: then.aspectRatio,
      simulated: row.simulated,
      costCents: row.cost_cents,
      createdAt: row.created_at.toISOString(),
      approvals: describeApprovals(before),
      content: describeContent(then),
      prompt: request.prompt,
      ...toFreshness(changes, acceptances.get(row.id), (accepted) =>
        withoutSettled(accepted, changes, before, now),
      ),
    };
  });
  return { candidates, selection, detected };
}

/** 定稿不能删除，所以正常不会用到。 */
const UNKNOWN: Origin = { ownerId: '', number: null };

const imagesOf = (materials: { kind: string; mediaId?: string }[]) =>
  new Set(materials.flatMap(({ mediaId }) => mediaId ?? []));

/** 快照里只有定稿的编号，从定稿查出它是哪个造型或地点的第几版。 */
async function readOrigins(
  db: Kysely<Database>,
  snapshots: SegmentSnapshot[],
): Promise<Map<string, Origin>> {
  const ids = new Set(
    snapshots.flatMap(({ location, characters }) => [
      location.approvedId,
      ...characters.flatMap(({ look }) => look?.approvedId ?? []),
    ]),
  );
  const rows = await db
    .selectFrom('approved_references')
    .select(['id', 'look_id', 'location_id', 'number'])
    .where('id', 'in', [...ids])
    .execute();
  return new Map(
    rows.map((row) => [
      row.id,
      { ownerId: row.look_id ?? row.location_id ?? '', number: row.number },
    ]),
  );
}

async function readVoices(
  db: Kysely<Database>,
  snapshots: SegmentSnapshot[],
): Promise<Map<string, string>> {
  const ids = new Set(
    snapshots.flatMap(({ shots }) =>
      shots.flatMap((shot) => shot.lines.flatMap((line) => line.speech?.jobId ?? [])),
    ),
  );
  if (ids.size === 0) return new Map();
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'input'])
    .where('id', 'in', [...ids])
    .execute();
  return new Map(rows.map((row) => [row.id, voiceName((row.input as SpeechInput).voiceId)]));
}

function describeApprovals({ segment, location, looks }: ComparedSegment): string[] {
  const version = (label: string, origin: Origin | undefined) =>
    `${label} 第 ${origin?.number ?? '?'} 版`;
  return [
    ...segment.characters.flatMap(({ characterId, name, look }) =>
      look ? [version(`${name}·${look.name}`, looks.get(characterId))] : [],
    ),
    version(segment.location.name, location),
  ];
}

/** 生成时的镜头内容，一项一行。空的不列。 */
function describeContent(segment: SegmentSnapshot): Candidate['content'] {
  const nameOf = (id: string) =>
    segment.characters.find((one) => one.characterId === id)?.name ?? '';
  const several = segment.shots.length > 1;
  const shots = segment.shots.flatMap((shot) => {
    const prefix = several ? `镜头 ${shot.number} ` : '';
    return [
      { label: '时长', value: `${seconds(shot.durationMs)} 秒` },
      { label: '景别', value: shot.size ? SHOT_SIZE_LABELS[shot.size] : '' },
      { label: '运镜', value: shot.cameraMove ? CAMERA_MOVE_LABELS[shot.cameraMove] : '' },
      ...SHOT_TEXT_FIELDS.map((field) => ({ label: SHOT_TEXT_LABELS[field], value: shot[field] })),
      { label: '出场角色', value: shot.cast.map(nameOf).join('、') },
      {
        label: '台词',
        value: shot.lines
          .map(({ characterId, text, tone, offscreen }) => {
            const notes = [offscreen && '画外音', tone].filter(Boolean).join('，');
            return `${nameOf(characterId)}${notes && `（${notes}）`}：${text}`;
          })
          .join('\n'),
      },
    ].map(({ label, value }) => ({ label: `${prefix}${label}`, value }));
  });
  return [
    ...shots,
    { label: '开场站位', value: segment.blocking },
    { label: '地点', value: segment.location.name },
    { label: '时间和光线', value: segment.time },
    {
      label: '画风',
      value: [STYLE_TYPE_LABELS[segment.style.type], segment.style.description]
        .filter(Boolean)
        .join('，'),
    },
  ].filter(({ value }) => value !== '');
}
