import type { TextModel } from '@green-fruit/models';
import { createSimulatedTextModel } from '@green-fruit/models/simulated-text';
import type {
  Breakdown,
  BreakdownOperation,
  Episode,
  Script,
  ScriptEpisode,
  Work,
  WorkScripts,
} from '@green-fruit/shared';
import { expect } from 'vitest';
import { splitScript } from '../../apps/worker/src/breakdown.ts';
import type { Studio } from './studio.ts';

type Client = Awaited<ReturnType<Studio['signedIn']>>;
const id = () => crypto.randomUUID();

/** 像界面一样导入、拆分、修改和确认。用 try 开头的返回原始的回答，其余的都要成功。 */
export function scriptClient(client: Client) {
  const get = async <T>(url: string): Promise<T> => {
    const response = await client.send('GET', url);
    expect([url, response.statusCode]).toEqual([url, 200]);
    return response.json();
  };
  const succeed = async <T>(
    sent: Promise<{ statusCode: number; body: string; json: () => unknown }>,
  ): Promise<T> => {
    const response = await sent;
    expect([response.statusCode, response.body]).toEqual([
      expect.toBeOneOf([200, 201]),
      expect.anything(),
    ]);
    return response.json() as T;
  };

  const newWork = () =>
    succeed<Work>(
      client.send('POST', '/api/works', {
        body: {
          requestId: id(),
          name: '雨夜站台',
          aspectRatio: '9:16',
          styleType: 'anime',
          styleDescription: '',
        },
      }),
    );
  const tryPaste = (workId: string, text: string, requestId = id(), name = '') =>
    client.send('POST', `/api/works/${workId}/scripts`, { body: { requestId, name, text } });
  const paste = (workId: string, text: string) => succeed<Script>(tryPaste(workId, text));
  const tryUpload = (workId: string, bytes: Buffer, fileName: string, requestId = id()) =>
    client.send(
      'POST',
      `/api/works/${workId}/scripts/file?${new URLSearchParams({ requestId, fileName })}`,
      { body: bytes, headers: { 'content-type': 'application/octet-stream' } },
    );
  const readScripts = (workId: string) => get<WorkScripts>(`/api/works/${workId}/scripts`);
  const readEpisode = (episodeId: string) =>
    get<ScriptEpisode>(`/api/script-episodes/${episodeId}`);

  /** 一次提交的内容。像刚刷新过的页面一样，写的是现在最近的一次拆分。 */
  async function draftSubmission(workId: string, scriptEpisodeIds: string[], requestId = id()) {
    const { model, scripts } = await readScripts(workId);
    const episodes = scripts.flatMap((script) => script.episodes);
    const lastJobId = (one: string) => episodes.find((episode) => episode.id === one)?.job?.id;
    return {
      requestId,
      fingerprint: model.fingerprint,
      scriptEpisodes: scriptEpisodeIds.map((one) => ({
        id: one,
        lastJobId: lastJobId(one) ?? null,
      })),
    };
  }
  async function trySubmit(...args: Parameters<typeof draftSubmission>) {
    return client.send('POST', `/api/works/${args[0]}/breakdowns`, {
      body: await draftSubmission(...args),
    });
  }
  const submit = (...args: Parameters<typeof trySubmit>) =>
    succeed<WorkScripts>(trySubmit(...args));

  const readBreakdown = (breakdownId: string) => get<Breakdown>(`/api/breakdowns/${breakdownId}`);
  /** 这一集最新的拆分稿。 */
  async function latest(episodeId: string): Promise<Breakdown> {
    const { breakdowns } = await readEpisode(episodeId);
    const [first] = breakdowns;
    if (!first) throw new Error('还没有拆分稿');
    return readBreakdown(first.id);
  }
  const tryEdit = (seen: Breakdown, ...operations: BreakdownOperation[]) =>
    client.send('PATCH', `/api/breakdowns/${seen.id}`, {
      body: { version: seen.version, saveId: id(), operations },
    });
  const edit = (...args: Parameters<typeof tryEdit>) => succeed<Breakdown>(tryEdit(...args));
  const tryRevert = (seen: Breakdown, to: number) =>
    client.send('POST', `/api/breakdowns/${seen.id}/revert`, {
      body: { version: seen.version, saveId: id(), to },
    });
  const revert = (...args: Parameters<typeof tryRevert>) => succeed<Breakdown>(tryRevert(...args));
  const tryConfirm = (seen: Breakdown, { requestId = id(), again = false } = {}) =>
    client.send('POST', `/api/breakdowns/${seen.id}/confirm`, {
      body: { requestId, version: seen.version, again },
    });
  const confirm = (...args: Parameters<typeof tryConfirm>) => succeed<Episode>(tryConfirm(...args));

  /** 按提示处理掉全部必须处理的问题：没有写明的地点和说话的人都随便填一个。 */
  async function settle(draft: Breakdown): Promise<Breakdown> {
    let current = draft;
    for (let round = 0; round < 50; round += 1) {
      const issue = current.issues.find((one) => one.blocking);
      if (!issue) return current;
      current = await edit(current, ...answerFor(current, issue.code, issue.shotIds));
    }
    throw new Error(`处理不完：${current.issues.map((issue) => issue.title).join('；')}`);
  }

  return {
    ...client,
    newWork,
    tryPaste,
    paste,
    tryUpload,
    readScripts,
    readEpisode,
    draftSubmission,
    trySubmit,
    submit,
    readBreakdown,
    latest,
    tryEdit,
    edit,
    tryRevert,
    revert,
    tryConfirm,
    confirm,
    settle,
  };
}
export type ScriptClient = ReturnType<typeof scriptClient>;

function answerFor({ content }: Breakdown, code: string, shotIds: string[]): BreakdownOperation[] {
  if (code === 'no_location') {
    const scene = content.scenes.find((one) => one.shots.some((shot) => shotIds.includes(shot.id)));
    return [{ type: 'edit_scene', sceneId: scene?.id ?? '', changes: { location: '某处' } }];
  }
  if (code === 'no_speaker') {
    const [character] = content.characters;
    if (!character) return [{ type: 'add_character', name: '沈砚' }];
    return content.scenes
      .flatMap((scene) => scene.shots.flatMap((shot) => shot.lines))
      .filter((line) => line.characterId === null)
      .map((line) => ({
        type: 'edit_line',
        lineId: line.id,
        changes: { characterId: character.id },
      }));
  }
  throw new Error(`不知道怎么处理 ${code}`);
}

/** 让排队中的拆分任务都做完，不启动后台进程。用的是和后台一样的代码。 */
export async function runBreakdowns(
  { db }: Studio,
  model: TextModel = createSimulatedTextModel({ delayMs: 0 }),
) {
  const jobs = await db
    .selectFrom('jobs')
    .selectAll()
    .where('kind', '=', 'breakdown')
    .where('status', '=', 'queued')
    .orderBy('id')
    .execute();
  for (const job of jobs) await splitScript({ db }, job, model);
}

/** 让数据库拒绝这个任务的拆分稿，代替各种想不到的、一直处理不了的情况。错误编号不是常见的那几种。 */
export async function rejectBreakdownsOf({ pool }: Studio, jobId: string) {
  await pool.query(`
    create function reject_breakdown() returns trigger language plpgsql as $$
    begin
      raise exception '测试：存不了';
    end $$;
    create trigger reject_breakdown before insert on breakdowns
      for each row when (new.job_id = '${jobId}') execute function reject_breakdown();`);
}
/** 不等下一次重试的时间，也可以当作已经试过几次。 */
export const retryNow = ({ pool }: Studio, jobId: string, attempts?: number) =>
  pool.query(
    'update jobs set next_attempt_at = now(), attempts = coalesce($2, attempts) where id = $1',
    [jobId, attempts],
  );
export const allowBreakdowns = ({ pool }: Studio) =>
  pool.query('drop function reject_breakdown() cascade');
