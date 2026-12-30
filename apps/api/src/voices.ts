import type { Database } from '@green-fruit/db';
import {
  isMinimaxVoice,
  MINIMAX_VOICES,
  type MinimaxVoice,
  minimaxSpeech,
  type SpeechInput,
  type SpeechModel,
  speechModelOf,
  toVoiceId,
} from '@green-fruit/models';
import { type MinimaxAccess, readMinimaxAccess } from '@green-fruit/models/minimax';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type JobStatus,
  MINIMAX_SITE_LABELS,
  type Voice,
  type VoiceGroup,
  type VoiceSample,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { fingerprintOf } from './freshness.ts';

type ListedVoice = Omit<Voice, 'problem' | 'sample'> & Partial<Pick<MinimaxVoice, 'sites'>>;

const simulated = (id: string, name: string, description: string, group: VoiceGroup) => ({
  ...{ id: `simulated:${id}`, name, description, group },
  simulated: true,
});
/** 编号存在角色里。用过的不要去掉，不然界面会提示重新选择。 */
const VOICES: readonly ListedVoice[] = [
  simulated('young-woman-bright', '青年女声·明亮', '清脆、有活力', 'woman'),
  simulated('young-woman-calm', '青年女声·沉静', '平稳、克制', 'woman'),
  simulated('young-man-warm', '青年男声·温和', '自然、亲切', 'man'),
  simulated('young-man-cool', '青年男声·冷峻', '低沉、简短有力', 'man'),
  simulated('middle-woman', '中年女声', '成熟、稳重', 'woman'),
  simulated('middle-man', '中年男声', '厚实、有威严', 'man'),
  simulated('elder', '老年声', '缓慢、略带沙哑', 'elder'),
  simulated('child', '童声', '稚嫩、轻快', 'child'),
  ...MINIMAX_VOICES.map(({ id, name, group, sites }) => ({
    ...{ id: toVoiceId(id), name, group, sites },
    description: group === 'cantonese' ? 'MiniMax 的粤语音色' : 'MiniMax 的音色',
    simulated: false,
  })),
];
const byId = new Map(VOICES.map((voice) => [voice.id, voice]));

export const findVoice = (id: string | null) => (id === null ? undefined : byId.get(id));

/** 选了这个音色，现在为什么不能配音。能配时为 null。 */
export function voiceProblem(voice: ListedVoice, { site, problem }: MinimaxAccess): string | null {
  if (!isMinimaxVoice(voice.id)) return null;
  if (problem) return problem;
  return voice.sites?.includes(site)
    ? null
    : `${MINIMAX_SITE_LABELS[site]}没有“${voice.name}”这个音色，请重新选择`;
}

/** 一部作品里各人的配音用哪个模型，用来估价。还没有选音色的按模拟的算。 */
export async function readSpeechModels(
  db: Kysely<Database>,
  workId: string,
): Promise<(characterId: string) => SpeechModel> {
  const provider = await db
    .selectFrom('providers')
    .select('region')
    .where('protocol', '=', 'minimax')
    .executeTakeFirst();
  const site = provider?.region === 'intl' ? 'intl' : 'cn';
  const characters = await db
    .selectFrom('characters')
    .select(['id', 'voice_id'])
    .where('work_id', '=', workId)
    .execute();
  const voices = new Map(characters.map(({ id, voice_id }) => [id, voice_id]));
  return (id) => speechModelOf(voices.get(id) ?? null, site);
}

/** 试听念的话。换了它，以前做好的试听就和新的不是同一句，所以不要随便改。 */
export const SAMPLE_TEXT = '你来了。外面的雨下得真大，先坐一会儿吧，等雨停了，我们再一起走。';

/** 能选的音色。真实的要接上了供应商才列出来，而且只列那个站点有的。 */
export async function readVoices(db: Kysely<Database>, runtime: ModelRuntime): Promise<Voice[]> {
  const access = await readMinimaxAccess(db, runtime);
  const samples = await readSamples(db);
  return VOICES.filter(
    ({ sites }) => !sites || (access.provider !== null && sites.includes(access.site)),
  ).map(({ sites: _, ...voice }) => ({
    ...voice,
    // 站点没有的上面已经去掉了。
    problem: voice.simulated ? null : access.problem,
    sample: voice.simulated ? null : describeSample(voice.id, access, samples.get(voice.id)),
  }));
}

type Made = Pick<VoiceSample, 'result' | 'pending'>;

/** 每个音色做好的试听，和还没有结果的那一次。 */
async function readSamples(db: Kysely<Database>): Promise<Map<string, Made>> {
  const { rows } = await sql<{
    id: string;
    work_id: string;
    status: JobStatus;
    voice_id: string;
    media_id: string | null;
    duration_ms: number | null;
  }>`
    select distinct on (voice_id, is_done) jobs.id, jobs.work_id, jobs.status, voice_id,
      media.id as media_id, media.duration_ms
    from jobs
      cross join lateral (
        select jobs.input ->> 'voiceId' as voice_id, jobs.status = 'succeeded' as is_done) as own
      left join job_files as file on file.job_id = jobs.id and file.role = 'result'
      left join media_files as media on media.id = file.media_id
    where jobs.kind = 'voice_sample' and jobs.status not in ('failed', 'cancelled')
    order by voice_id, is_done, jobs.created_at desc, jobs.id desc`.execute(db);
  const samples = new Map<string, Made>();
  for (const row of rows) {
    const made = samples.get(row.voice_id) ?? { result: null, pending: null };
    if (row.status !== 'succeeded') {
      made.pending = { jobId: row.id, workId: row.work_id, status: row.status };
    } else if (row.media_id) {
      made.result = { mediaId: row.media_id, durationMs: row.duration_ms ?? 0 };
    }
    samples.set(row.voice_id, made);
  }
  return samples;
}

function describeSample(
  voiceId: string,
  { site, problem }: MinimaxAccess,
  { result, pending }: Made = { result: null, pending: null },
): VoiceSample {
  const model = minimaxSpeech(site);
  const cents = model.cents(model.characters(SAMPLE_TEXT));
  // 做好过的不用再做，正在做的等它。
  const canMake = !problem && !result && !pending;
  return {
    ...{ result, pending, cents },
    fingerprint: canMake
      ? fingerprintOf(['voice_sample', voiceId, model.model, site, SAMPLE_TEXT, cents])
      : null,
  };
}

const noSample = (problem: string) => ({ problem, fingerprint: null, job: null });

/** 做一个试听要提交什么。不能做时返回原因。 */
export async function quoteSample(db: Kysely<Database>, runtime: ModelRuntime, voiceId: string) {
  const access = await readMinimaxAccess(db, runtime);
  const voice = findVoice(voiceId);
  if (!voice || voice.simulated) return noSample('这个音色没有试听');
  const problem = voiceProblem(voice, access);
  if (problem) return noSample(problem);
  const sample = describeSample(voiceId, access, (await readSamples(db)).get(voiceId));
  if (sample.result) return noSample('这个音色已经有试听了，直接听就行');
  if (sample.pending) return noSample('这个音色的试听正在做，或者还等人处理');
  const model = minimaxSpeech(access.site);
  const input: SpeechInput = {
    ...{ text: SAMPLE_TEXT, voiceId, site: access.site },
    scenario: 'success',
  };
  return {
    fingerprint: sample.fingerprint,
    problem: '',
    job: {
      kind: 'voice_sample' as const,
      item: voiceId,
      model,
      providerId: access.provider?.id ?? null,
      input,
      estimatedCents: sample.cents,
    },
  };
}
