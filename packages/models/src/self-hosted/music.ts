import { type MusicJobKind, toModelLyrics } from '@green-fruit/shared';
import {
  type MusicModel,
  type MusicVendor,
  SELF_HOSTED_STABLE_AUDIO,
  SELF_HOSTED_YUE2,
} from '../music.ts';
import { askForFile, type SandAiRequest } from '../sand-ai/request.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { RejectedError, RetryLaterError } from '../video.ts';
import {
  checkMachine,
  describe,
  explainFailure,
  explainNotSent,
  isNotSent,
  type Machine,
} from './server.ts';

/*
 * 自己部署的音乐服务，接口是仓库里 deploy/yue2 和 deploy/music 的 server.py。一次只做一件，一次请求就有结果。服务本身没有密码，
 * 只听机器自己的 127.0.0.1，平常经过隧道连；前面另外加了要密钥的代理时，也照样带上。
 */

/** 写谱、唱、再对歌词，加上经过隧道下载，平常三四分钟。 */
const TIMEOUT_MS = 25 * 60_000;
const LOST = '没有编号，找不回来，也没有另外花钱，请再出一次';
/** 一首几十 MB 的无损声音，分人声的有两条。 */
const PACK_MAX_BYTES = 250 * 1024 * 1024;

/** 谱上看得出有多长、几时开口。前奏太长的去掉几小节，结尾留出余音，见 deploy/yue2/README.md。 */
const FIT = { tries: 6, intro: 12, ending: 6, seconds: [0, 360] };
/** 官方建议写在最前面，少一些像人声的声音。 */
const SCORE_PREFIX = 'TrackType: Music, VocalType: Instrumental, ';

const IS_YUE2 = /^yue2/i;
const IS_STABLE_AUDIO = /^(medium|stable-audio)/i;
const nameOfService = { song: 'YuE2', score: 'Stable Audio 3' };

/** 机器上不是要用的服务时，说明原因。两个服务的端口不一样，最容易填反。 */
function mismatch({ makes }: MusicModel, served: string): string | null {
  const [is, other] = makes === 'song' ? [IS_YUE2, IS_STABLE_AUDIO] : [IS_STABLE_AUDIO, IS_YUE2];
  if (is.test(served)) return null;
  const wanted = nameOfService[makes];
  return other.test(served)
    ? `这个地址上是 ${nameOfService[makes === 'song' ? 'score' : 'song']}，不是 ${wanted}：两个服务的端口不一样，请核对地址`
    : `这个地址上不是 ${wanted} 的服务，请核对地址`;
}

const readModel = (body: Record<string, unknown>) =>
  typeof body.model === 'string' ? body.model : '';

/** 能不能用，上面是不是要用的服务。不能用时抛出的错误都表示还没有交出去。返回它会什么。 */
async function checkMusic(runtime: ModelRuntime, machine: Machine, model: MusicModel) {
  const body = await checkMachine(runtime, machine);
  const problem = mismatch(model, readModel(body));
  if (problem) throw new RejectedError(problem);
  return {
    /** 没有这一项的是以前的服务，不认识 fit 和 listen。 */
    isNew: 'listens' in body,
    listens: body.listens === true,
  };
}
export const checkMusicMachine = async (
  runtime: ModelRuntime,
  machine: Machine,
  model: MusicModel,
): Promise<void> => {
  await checkMusic(runtime, machine, model);
};

/** 测试连接：连不连得上，是不是要用的服务，会不会对歌词。不生成。 */
export async function testMusicMachine(
  runtime: ModelRuntime,
  machine: Machine,
  model: MusicModel,
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string }> {
  try {
    const body = await checkMachine(runtime, machine, undefined, signal);
    const problem = mismatch(model, readModel(body));
    if (problem) return { ok: false, message: `能连上，但${problem}` };
    const message = `能连上，机器上有 ${nameOfService[model.makes]}`;
    if (!model.listens || body.listens === true) return { ok: true, message };
    return { ok: true, message: `${message}。还不能对歌词、分人声：${HOW_TO_LISTEN}` };
  } catch (error) {
    if (signal?.aborted) throw error;
    const reason = explainFailure(error, machine.name);
    return { ok: false, message: reason instanceof Error ? reason.message : String(reason) };
  }
}
const HOW_TO_LISTEN =
  '请用新的 deploy/yue2 再运行一次 prepare.sh，把对歌词要的东西也放进去，然后重新开机';

export function createSelfHostedMusicVendor(
  model: MusicModel,
  {
    runtime,
    timeoutMs = TIMEOUT_MS,
    ...machine
  }: Machine & {
    runtime: ModelRuntime;
    timeoutMs?: number;
  },
): MusicVendor {
  return {
    model: model.model,
    simulated: false,
    giveUpAfterMs: runtime.selfHosted.giveUpAfterMs.submit,
    async make({ kind, lyrics, style, seconds, seed, song, onReady, signal }) {
      const isOwn = kind === 'score' ? SELF_HOSTED_STABLE_AUDIO : SELF_HOSTED_YUE2;
      if (isOwn.model !== model.model) throw new RejectedError(`${model.label} 做不了这个`);
      const { isNew, listens } = await checkMusic(runtime, machine, model);
      if (kind === 'song_parts' && !listens) {
        throw new RejectedError(`这台机器还不能对歌词、分人声。${HOW_TO_LISTEN}`);
      }
      await onReady?.();
      const asked: Record<MusicJobKind, () => Pick<SandAiRequest, 'path' | 'body'>> = {
        song: () => ({
          path: '/v1/songs',
          body: {
            ...{ style, lyrics: toModelLyrics(lyrics), seed },
            ...(isNew ? { fit: FIT } : {}),
            ...(listens ? { listen: true } : {}),
          },
        }),
        score: () => ({
          path: '/v1/music',
          body: { prompt: `${SCORE_PREFIX}${style}`, seconds: seconds ?? 60, seed },
        }),
        song_parts: () => ({
          path: '/v1/listen',
          body: {
            audio: Buffer.from(song ?? []).toString('base64'),
            lyrics: toModelLyrics(lyrics),
            stems: true,
          },
        }),
      };
      const { answer, file } = await askForFile(
        runtime,
        { baseUrl: machine.baseUrl, key: machine.key, allowsLoopback: true },
        {
          ...{ method: 'POST', timeoutMs, maxBytes: PACK_MAX_BYTES },
          ...asked[kind](),
          ...(signal ? { signal } : {}),
        },
      ).catch((error) => {
        if (isNotSent(error)) throw explainNotSent(error, machine.name);
        throw new RejectedError(`等机器做的时候断开了，或者等得太久，没有拿到。${LOST}`);
      });
      if (answer.status === 429) throw new RetryLaterError(describe(answer));
      if (answer.status >= 500) throw new RejectedError(`${describe(answer)}，没有做出来`);
      if (!answer.ok) throw new RejectedError(describe(answer));
      if (!file || file.length === 0) {
        throw new RejectedError('机器说做好了，但是没有给声音，请再出一次');
      }
      return { pack: file };
    },
  };
}
