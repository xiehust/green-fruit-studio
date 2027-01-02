import type { Database } from '@green-fruit/db';
import {
  type ComparedSegment,
  compareSegments,
  type DetectedChange,
  type Origin,
  type SegmentSnapshot,
  scheduleLines,
  type VideoInput,
  type VideoModel,
  videoModelId,
  videoModelOf,
  withoutSettled,
} from '@green-fruit/models';
import {
  CAMERA_MOVE_LABELS,
  type Candidate,
  EXTRA_SOUND_MS,
  type HeardLine,
  heardAs,
  importedMismatch,
  isTalking,
  judgeSpeech,
  type RequestMaterial,
  type Selection,
  SHOT_SIZE_LABELS,
  SHOT_TEXT_FIELDS,
  SHOT_TEXT_LABELS,
  type SpeechCheck,
  STYLE_TYPE_LABELS,
  seconds,
  type TimeSpan,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { readAcceptances, readSelections, toFreshness } from './freshness.ts';
import { openedOf, type SegmentContent } from './segments.ts';
import { isTrue, voiceOf } from './takes.ts';

export interface SegmentCandidates {
  /** 新的在前。 */
  candidates: Candidate[];
  selection: Selection | null;
  /** 每个候选的改动，包括不给人看的部分，确认时存下来。 */
  detected: Map<string, DetectedChange[]>;
}

/** 一个生成段的全部视频候选，各自和现在的内容比较，以及选用了哪个。 */
export async function readCandidates(
  db: Kysely<Database>,
  segmentId: string,
  content: SegmentContent,
): Promise<SegmentCandidates> {
  const contents = new Map([[segmentId, content]]);
  const listed = (await listCandidates(db, [segmentId])).get(segmentId);
  const compared = await compareCandidates(db, contents, listed?.jobIds ?? []);
  return {
    candidates: (listed?.jobIds ?? []).flatMap((id) => compared.get(id)?.candidate ?? []),
    selection: listed?.selection ?? null,
    detected: new Map([...compared].map(([id, { changes }]) => [id, changes])),
  };
}

export interface ListedCandidates {
  /** 新的在前。 */
  jobIds: string[];
  /** 每个候选的视频。 */
  mediaIds: Map<string, string>;
  /** 每个候选生成时那份内容的哈希。以前的任务没有。 */
  hashes: Map<string, string | null>;
  selection: Selection | null;
  /** 选用过又取消了，现在没有选用。 */
  isWithdrawn: boolean;
}

/** 每段有哪些候选，选用了哪个。不和现在的内容比较，所以很快。没有候选、也没有选用的不返回。 */
export async function listCandidates(
  db: Kysely<Database>,
  segmentIds: readonly string[],
): Promise<Map<string, ListedCandidates>> {
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .select(['jobs.id', 'jobs.segment_id', 'jobs.snapshot_hash', 'file.media_id'])
    .where('jobs.kind', '=', 'video')
    .where('jobs.status', '=', 'succeeded')
    .where('jobs.segment_id', '=', anyOf(segmentIds))
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();
  const selections = await readSelections(db, 'segment_id', [...segmentIds]);
  const rowsOf = Map.groupBy(rows, (row) => row.segment_id ?? '');
  return new Map(
    [...new Set([...rowsOf.keys(), ...selections.keys()])].map((segmentId) => {
      const own = rowsOf.get(segmentId) ?? [];
      return [
        segmentId,
        {
          jobIds: own.map((row) => row.id),
          mediaIds: new Map(own.map((row) => [row.id, row.media_id])),
          hashes: new Map(own.map((row) => [row.id, row.snapshot_hash])),
          selection: selections.get(segmentId) ?? null,
          isWithdrawn: selections.get(segmentId) === null,
        },
      ];
    }),
  );
}

/** 指定的几个候选，各自和它那一段现在的内容比较。contents 里没有的段不比较。 */
export async function compareCandidates(
  db: Kysely<Database>,
  contents: ReadonlyMap<string, SegmentContent>,
  jobIds: readonly string[],
): Promise<Map<string, { candidate: Candidate; changes: DetectedChange[] }>> {
  if (jobIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .leftJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select([
      'heard.lines as heard_lines',
      'heard.extra_ms',
      'heard.talk_ms',
      'heard.speech',

      'jobs.id',
      'jobs.segment_id',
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
    .where('jobs.id', '=', anyOf(jobIds))
    .execute();
  const inputs = new Map(rows.map((row) => [row.id, row.input as VideoInput]));
  // 导进来的不是照定稿和配音做的，不用查。
  const snapshots = [...inputs.values()].flatMap((one) => (one.imported ? [] : one.snapshot));
  const origins = await readOrigins(db, snapshots);
  const voices = await readVoices(db, snapshots);
  const heads = await readHeads(
    db,
    [...inputs].flatMap(([id, { imported, snapshot }]) => (imported && snapshot.span ? id : [])),
  );
  const acceptances = await readAcceptances(db, [...inputs.keys()]);
  /** 会带上哪几张参考图因模型而异，所以按候选自己的模型比较。只换模型不算过期。 */
  const nowFor = memoizeNow();

  const compared = rows.flatMap((row) => {
    const content = contents.get(row.segment_id ?? '');
    if (!content) return [];
    const { snapshot: then, request, imported } = inputs.get(row.id) as VideoInput;
    const before: ComparedSegment = {
      segment: withoutLines(then, content.sungOffscreen),
      location: origins.get(then.location.approvedId) ?? UNKNOWN,
      looks: new Map(
        then.characters.flatMap(({ characterId, look }) =>
          look ? [[characterId, origins.get(look.approvedId) ?? UNKNOWN]] : [],
        ),
      ),
      imageIds: then.opening ? approvedImages(then) : new Set(request.imageIds),
      readsEnglish: videoModelOf(row)?.readsEnglish === true,
      followsPreviz: request.previzId !== undefined,
      videoMs: row.duration_ms ?? 0,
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
    // 当时怎么拍的，就拿现在的那一份来比：只换了拍的方式，不算过期。
    const now = nowFor(content, model ?? content.videoModel, {
      isSpoken: then.voice !== undefined,
      isOpened: then.opening !== undefined,
    });
    // 导进来的和提示词、定稿没有关系，不会过期。MV 里的要看它还对不对得上歌。
    const changes = imported
      ? compareImported(content, then, {
          videoMs: row.duration_ms ?? 0,
          headMs: heads.get(row.id) ?? 0,
        })
      : compareSegments(before, now);
    const candidate: Candidate = {
      jobId: row.id,
      imported: imported ? { name: imported.name, isOriginal: imported.isOriginal } : null,
      modelLabel: row.model_label,
      mode: row.video_mode ?? 'realtime',
      upscale: model?.upscale ?? null,
      result: {
        mediaId: row.media_id,
        contentType: row.content_type,
        durationMs: row.duration_ms ?? 0,
      },
      aspectRatio: then.aspectRatio,
      frameRate: imported?.frameRate ?? model?.frameRate ?? DEFAULT_FRAME_RATE,
      ...describeTimes(then),
      // 里面几时说、说没说，都不知道。
      ...(imported ? { captions: [] } : {}),
      soundNotes: [
        ...describeSound(then, {
          heard: row.heard_lines ?? [],
          extraMs: row.extra_ms ?? 0,
          talkMs: row.talk_ms ?? 0,
          isImported: imported !== undefined,
        }),
        ...(request.voice ? describeSpoken(then, row.speech) : []),
      ],
      simulated: row.simulated,
      free: model?.free ?? false,
      costCents: row.cost_cents,
      createdAt: row.created_at.toISOString(),
      approvals: imported ? [] : describeApprovals(before),
      content: imported ? [] : describeContent(then),
      prompt: request.prompt,
      ...toFreshness(changes, acceptances.get(row.id), (accepted) =>
        withoutSettled(accepted, changes, before, now),
      ),
    };
    return [[row.id, { candidate, changes }] as const];
  });
  return new Map(compared);
}

/** 这几个视频在成片里开头裁掉多少。 */
async function readHeads(
  db: Kysely<Database>,
  jobIds: readonly string[],
): Promise<Map<string, number>> {
  if (jobIds.length === 0) return new Map();
  const { rows } = await sql<{ job_id: string; head_ms: number }>`
    select cut ->> 'jobId' as job_id, (cut -> 'headMs')::int as head_ms
    from final_cuts, jsonb_array_elements(settings -> 'shots') as cut
    where (cut ->> 'jobId')::uuid = ${anyOf(jobIds)}`.execute(db);
  return new Map(rows.map((row) => [row.job_id, row.head_ms]));
}

const MISMATCHES = {
  song: '换了一首歌，导入的视频唱的是原来那首',
  start: '切点挪早了，导入的视频没有前面那一截，嘴和歌对不上',
  end: '切点挪了，导入的视频不够长',
};
/** 导进来的视频照着歌的哪一秒，导的时候就定了。之后切点挪了、换了歌，对不上的要说，不然嘴和歌错开了也看不出来。 */
function compareImported(
  { snapshot, singerId }: SegmentContent,
  then: SegmentSnapshot,
  length: { videoMs: number; headMs: number },
): DetectedChange[] {
  const [was, now] = [then.span, snapshot.span];
  if (!was || !now) return [];
  const why = importedMismatch({ ...now, singerId }, was, length);
  if (!why) return [];
  const describe = ({ startMs, endMs }: TimeSpan) =>
    `歌里 ${seconds(startMs)} 到 ${seconds(endMs)} 秒`;
  return [
    {
      key: 'imported.span',
      value: JSON.stringify([why, now]),
      what: `${MISMATCHES[why]}，要重拍或者重新导入`,
      ...(why === 'song'
        ? { before: '原来那首歌', after: '现在这首歌' }
        : { before: describe(was), after: describe(now) }),
    },
  ];
}

/** 视频里的声音和发出去的录音比过之后，选用之前就该知道的。 */
function describeSound(
  { shots }: SegmentSnapshot,
  {
    heard,
    extraMs,
    talkMs,
    isImported,
  }: { heard: readonly HeardLine[]; extraMs: number; talkMs: number; isImported: boolean },
): string[] {
  const textOf = new Map(shots.flatMap(({ lines }) => lines.map(({ id, text }) => [id, text])));
  const unfinished = heard.filter((line) => heardAs(line) === 'partial');
  const isWhole = heard.length > 0 && heard.every((line) => heardAs(line) === 'whole');
  return [
    ...unfinished.map(({ lineId }) => `视频里这句话没有说完：“${textOf.get(lineId) ?? ''}”`),
    ...(isWhole && extraMs >= EXTRA_SOUND_MS ? ['视频里除了配音，还有别的声音'] : []),
    ...(isTalking(
      talkMs,
      shots.map(({ english }) => english?.sound ?? ''),
    )
      ? [
          `没有台词，视频里却像是有人在说话，${isImported ? '' : '可能是模型自己编的，'}成片里先不放它的声音`,
        ]
      : []),
  ];
}

/** 照标准音拍的，听写核对出来哪里不对。没有核对的不说：候选本来就要自己听一遍。 */
function describeSpoken({ shots }: SegmentSnapshot, speech: SpeechCheck | null): string[] {
  const names = new Map(
    shots.flatMap(({ number, lines }) =>
      lines.map(({ id }, at) => [id, `镜头 ${number} 第 ${at + 1} 句`] as const),
    ),
  );
  const { problems, details } = judgeSpeech(speech, (id) => names.get(id) ?? '');
  return [...problems, ...details];
}

/** 后来标成画外唱的那几句，现在的内容里没有，当时的也去掉再比：画面里本来就没有人在说，不用重新拍。 */
const withoutLines = (segment: SegmentSnapshot, without: ReadonlySet<string>): SegmentSnapshot =>
  without.size === 0
    ? segment
    : {
        ...segment,
        shots: segment.shots.map((shot) => ({
          ...shot,
          lines: shot.lines.filter(({ id }) => !without.has(id)),
        })),
      };

/** 同一段、同一个模型、同一种拍法只算一次。 */
function memoizeNow() {
  const nows = new Map<SegmentContent, Map<string, ComparedSegment>>();
  return (content: SegmentContent, model: VideoModel, way: FilmedWay): ComparedSegment => {
    const own = nows.get(content) ?? new Map<string, ComparedSegment>();
    nows.set(content, own);
    const key = `${videoModelId(model)} ${way.isSpoken} ${way.isOpened}`;
    const now = own.get(key) ?? toCompared(content, model, way);
    own.set(key, now);
    return now;
  };
}

/** 当时是怎么拍的：照不照标准音说，是不是从开场图开始。 */
interface FilmedWay {
  isSpoken: boolean;
  isOpened: boolean;
}

/** 从开场图开始拍的不带定稿的图，可是开场图是照它们画的，所以全都算发过：重新定稿换了图，人就不是原来的样子了。 */
const approvedImages = ({ characters, location }: SegmentSnapshot) =>
  new Set(
    [location, ...characters.flatMap(({ look }) => look ?? [])].flatMap(({ images }) =>
      images.map(({ id }) => id),
    ),
  );

/** 现在的内容，写成可以和生成时比较的样子。 */
function toCompared(
  { snapshot: dubbed, spoken, location, looks, speech, opening }: SegmentContent,
  model: VideoModel,
  { isSpoken, isOpened }: FilmedWay,
): ComparedSegment {
  const own = (isSpoken && spoken) || dubbed;
  if (isOpened) {
    // 选好的那张不管现在用不用：改成照老办法拍，不会让拍好的过期。白模没有带过。
    const { previz, ...plain } = own;
    const segment = opening ? openedOf(own, opening) : plain;
    return {
      ...{ segment, location, looks, speech, followsPreviz: false },
      readsEnglish: model.readsEnglish === true,
      imageIds: approvedImages(segment),
    };
  }
  const snapshot = own;
  let materials: RequestMaterial[] | undefined;
  // 要拼一次提示词才知道会发送什么。内容没变时用不到，所以用到才算。
  const sent = () => {
    materials ??= model.prepare(snapshot).request.materials;
    return materials;
  };
  return {
    segment: snapshot,
    location,
    looks,
    speech,
    readsEnglish: model.readsEnglish === true,
    get imageIds() {
      return new Set(sent().flatMap((one) => (one.kind === 'image' ? one.mediaId : [])));
    },
    get followsPreviz() {
      return sent().some(({ kind }) => kind === 'video');
    },
  };
}

/** 定稿不能删除，所以正常不会用到。 */
const UNKNOWN: Origin = { ownerId: '', number: null };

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
    .where('id', '=', anyOf([...ids]))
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
    .select(['id', sql<string>`input->>'voiceId'`.as('voice_id'), isTrue('uploaded')])
    .where('id', '=', anyOf([...ids]))
    .execute();
  return new Map(
    rows.map((row) => [row.id, voiceOf({ voiceId: row.voice_id, uploaded: row.uploaded })]),
  );
}

function describeApprovals({ segment, location, looks }: ComparedSegment): string[] {
  const version = (label: string, origin: Origin | undefined) =>
    `${label} 第 ${origin?.number ?? '?'} 版`;
  return [
    ...segment.characters.flatMap(({ characterId, name, look }) =>
      look ? [version(`${name}·${look.name}`, looks.get(characterId))] : [],
    ),
    version(segment.location.name, location),
    ...(segment.previz ? [`白模 第 ${segment.previz.number} 版`] : []),
    ...(segment.opening ? [`从开场图第 ${segment.opening.number} 张开始`] : []),
  ];
}

/** 模型已经去掉了的旧候选用这个。 */
const DEFAULT_FRAME_RATE = 24;

/** 每句台词、每个镜头在视频里的时间，和提示词里写的一样。 */
function describeTimes({ shots }: SegmentSnapshot): Pick<Candidate, 'captions' | 'shots'> {
  const timeline = scheduleLines(shots);
  return {
    captions: timeline.flatMap(({ lines }) =>
      lines.map(({ text, startMs, endMs }) => ({ text, startMs, endMs })),
    ),
    shots: timeline.map(({ shot: { id, number }, startMs, endMs }) => ({
      id,
      number,
      startMs,
      endMs,
    })),
  };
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
          .map(({ characterId, text, tone, offscreen, pauseMs }) => {
            const pause = pauseMs !== undefined && `先停 ${seconds(pauseMs)} 秒`;
            const notes = [offscreen && '画外音', tone, pause].filter(Boolean).join('，');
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
