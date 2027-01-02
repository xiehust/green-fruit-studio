import { type Answer, askServer, NoAnswerError, type SandAiRequest } from '../sand-ai/request.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { NotConnectedError, RefusedError } from '../text/connection.ts';
import { MachineOffError, RejectedError, RetryLaterError, UnreachableError } from '../video.ts';

/** 自己部署的一台机器，上面是 vLLM-Omni。 */
export interface Machine {
  /** 主人给这台机器起的名称，说明原因时用。 */
  name: string;
  /** 主人填的地址，已经整理过，不带 /v1。 */
  baseUrl: string;
  /** 没有密钥时为 null。 */
  key: string | null;
}

/** 看看机器在不在，最多等多久。 */
export const HEALTH_MS = 10_000;
export const QUERY_MS = 20_000;

/** 问自己的机器。写明是本机的地址不用放行。 */
export const askMachine = (
  runtime: Pick<ModelRuntime, 'allowedHosts' | 'resolve'>,
  { baseUrl, key }: Machine,
  request: SandAiRequest,
) => askServer(runtime, { baseUrl, key, allowsLoopback: true }, request);

/** 机器平时是关着的，用的时候才开，所以先说没有开。 */
const describeOff = (name: string) => `连不上，“${name}”没有开，或者隧道断了`;

const REFUSED = {
  blocked_address:
    '这个地址指向内网或云主机的内部地址，已经拦下。如果就是要用它，请在服务器的环境变量 MODEL_ALLOWED_HOSTS 里放行',
  insecure: '这个地址没有加密，没有发出请求',
};

const WEB_PAGE = '服务器返回的是网页，不是接口的回答，请核对地址';
const REDIRECT = '服务器要求跳转到别处，没有跟过去，请核对地址';

/** 分清是被我们拒绝，还是连不上。经过隧道时，机器关了可能是连不上，也可能是连上之后没有回答，都算连不上。 */
export function explainFailure(error: unknown, name: string): unknown {
  if (error instanceof NotConnectedError || error instanceof NoAnswerError) {
    return new UnreachableError(describeOff(name));
  }
  if (!(error instanceof RefusedError)) return error;
  const { refusal } = error;
  if (refusal === 'web_page') return new Error(WEB_PAGE);
  if (refusal === 'redirect') return new Error(REDIRECT);
  return new RejectedError(REFUSED[refusal]);
}

/** 根本没有连上，或者被我们拒绝，请求没有发出去。 */
export const isNotSent = (error: unknown) =>
  error instanceof NotConnectedError || error instanceof RefusedError;

/** 还没有交出去就连不上的，过一会儿再试。 */
export const toRetry = (reason: unknown) =>
  reason instanceof UnreachableError ? new MachineOffError(reason.message) : reason;

/** 只是先问一问就出错的，确定还没有交出去：连不上的等一等，别的要人先改好。 */
export function explainNotSent(error: unknown, name: string): Error {
  const reason = toRetry(explainFailure(error, name));
  if (reason instanceof MachineOffError || reason instanceof RejectedError) return reason;
  return new RejectedError(messageOf(reason));
}

/** 服务器的原文可能带着请求内容，不显示，也不存。 */
export function describe({ status }: Answer): string {
  const hints: Record<number, string> = {
    400: '服务器说请求不合要求',
    401: '密钥不对，请管理员重新填写',
    403: '服务器不让用这个密钥',
    404: '服务器上没有这个接口，请核对地址',
    413: '服务器说素材太大',
    422: '服务器说请求不合要求',
    429: '服务器说太频繁',
  };
  return `${hints[status] ?? (status >= 500 ? '服务器出错' : '服务器返回了错误')}（HTTP ${status}）`;
}

/**
 * 看看机器现在能不能用，不生成。没有开或者还在启动时抛出 MachineOffError，等一会儿就好；地址或密钥不对时抛出
 * RejectedError，等多久都一样，要人先改好。返回它说了什么，vLLM-Omni 的是空的。
 */
export async function checkMachine(
  runtime: Pick<ModelRuntime, 'allowedHosts' | 'resolve'>,
  machine: Machine,
  timeoutMs = HEALTH_MS,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const { name } = machine;
  const answer = await askMachine(runtime, machine, {
    ...{ method: 'GET', path: '/health', timeoutMs },
    ...(signal ? { signal } : {}),
  }).catch((error) => {
    if (signal?.aborted) throw error;
    throw explainNotSent(error, name);
  });
  if (answer.ok) return answer.body;
  if (answer.status >= 500 || answer.status === 429) {
    throw new MachineOffError(`“${name}”还没有准备好（HTTP ${answer.status}），可能正在启动`);
  }
  throw new RejectedError(describe(answer));
}

const messageOf = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** 机器上的模型叫什么，例如部署时的路径。 */
export async function readServed(
  runtime: Pick<ModelRuntime, 'allowedHosts' | 'resolve'>,
  machine: Machine,
  signal?: AbortSignal,
): Promise<{ names: string[] } | { problem: string }> {
  const answer = await askMachine(runtime, machine, {
    ...{ method: 'GET', path: '/v1/models', timeoutMs: QUERY_MS },
    ...(signal ? { signal } : {}),
  });
  if (!answer.ok) return { problem: describe(answer) };
  const { data } = answer.body;
  const names = Array.isArray(data) ? data.map((one: { id?: unknown } | null) => one?.id) : [];
  return { names: names.filter((name) => typeof name === 'string') };
}

/**
 * 提交之前看看机器能不能用，上面是不是要用的模型。不能用时抛出的错误和 checkMachine 一样，都表示还没有交出去。waits
 * 是模型不对时不结束，等人换好再交。
 */
export async function checkReady(
  runtime: Pick<ModelRuntime, 'allowedHosts' | 'resolve'>,
  machine: Machine,
  {
    mismatch,
    waits = false,
  }: { mismatch?(names: readonly string[]): string | null; waits?: boolean },
  healthMs = HEALTH_MS,
): Promise<void> {
  await checkMachine(runtime, machine, healthMs);
  if (!mismatch) return;
  const served = await readServed(runtime, machine).catch((error) => {
    throw explainNotSent(error, machine.name);
  });
  // 能不能用刚看过，这一项没有回答好就不拦，按选的交。
  const problem = 'names' in served ? mismatch(served.names) : null;
  if (problem) throw waits ? new RetryLaterError(problem) : new RejectedError(problem);
}

/** 测试连接：连不连得上，准备好了没有，再由 judge 看机器上是不是要用的模型。不生成。 */
export async function testMachine(
  runtime: ModelRuntime,
  machine: Machine,
  judge: (names: readonly string[]) => { ok: boolean; message: string },
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string }> {
  try {
    await checkMachine(runtime, machine, HEALTH_MS, signal);
    const served = await readServed(runtime, machine, signal);
    return 'problem' in served ? { ok: false, message: served.problem } : judge(served.names);
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, message: messageOf(explainFailure(error, machine.name)) };
  }
}
