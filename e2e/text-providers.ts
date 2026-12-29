import type { TextProtocol } from '@green-fruit/shared';
import {
  type Answer,
  errorBody,
  type ReceivedRequest,
  startTextProvider,
} from '../test/support/text-provider.ts';
import { FILTERED } from './image-provider.ts';

/** 假的供应商用的端口，紧跟在 studio 的后面，所以改 E2E_PORT 时一起变。 */
const PROTOCOLS: TextProtocol[] = ['openai', 'anthropic', 'bedrock'];
const portOf = (protocol: TextProtocol) =>
  Number(process.env.E2E_PORT || 4199) + 1 + PROTOCOLS.indexOf(protocol);
const hostOf = (protocol: TextProtocol) => `127.0.0.1:${portOf(protocol)}`;

/** 主人会填的接口地址。 */
export const baseUrlOf = (protocol: 'openai' | 'anthropic') =>
  `http://${hostOf(protocol)}${protocol === 'openai' ? '/v1' : ''}`;
/** 假的 Amazon Bedrock，身份也是假的。出图的那一套 studio 用另一个会画图的，见 image-provider.ts。 */
export const fakeBedrock = () => ({
  endpoint: process.env.E2E_BEDROCK ?? `http://${hostOf('bedrock')}`,
  credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'fake-for-tests' },
});
export const allowedHosts = () => PROTOCOLS.map(hostOf).join(',');

/** 用这个密钥会被拒绝，而且假的供应商会把它原样写进错误信息里。 */
export const WRONG_KEY = 'wrong-key-Zx81-0bad';

const READY = '{"studio_ready":true,"studio_mark":"green-fruit"}';
/** 描述里写着它，整理时就被认出来要像真人。 */
export const REFUSED = '像刘某某';
/** 描述里写着它，英文能整理好，但是图片供应商不给图。 */
export const BLOCKED = '供应商会拦下';
/** 整理提示词时的回答。 */
const part = (zh: string, en: string) => ({ zh, en, asked: false });
const ENGLISH = {
  ...{ realPerson: null, style: '', avoid: 'belt', assumedOrigin: true },
  key: [
    part('十八岁', 'East Asian woman aged 18'),
    part('黑色长直发', '(long straight black hair:1.4)'),
    part('白衬衫', '(white shirt:1.4)'),
  ],
  rest: [part('袖口挽起', 'rolled up sleeves')],
  figure: 'woman',
  outfit: 'skirt',
  hair: 'long',
};
const modelOf = ({ url, body }: ReceivedRequest) =>
  String(body.model ?? decodeURIComponent(/\/model\/([^/]+)/.exec(url)?.[1] ?? ''));

/** 怎样回答由模型名决定，测试在界面上填什么名字，就遇到什么情况。 */
const answerAs =
  (protocol: TextProtocol) =>
  (request: ReceivedRequest): Answer => {
    const refuse = (status: number, type: string, message = '') => ({
      status,
      body: { ...errorBody(protocol, type, message), __type: type },
    });
    const sent = `${request.headers.authorization ?? ''}${request.headers['x-api-key'] ?? ''}`;
    if (sent.includes(WRONG_KEY)) return refuse(401, 'authentication_error', `你发的是 ${sent}`);
    const model = modelOf(request);
    if (model.includes('missing')) return refuse(404, 'model_not_found');
    if (model.includes('denied')) return refuse(403, 'AccessDeniedException');
    if (model.includes('prompt-only') && request.level !== 'prompt') {
      return refuse(400, 'invalid_request_error');
    }
    if (model === 'prompt-writer') {
      const asked = JSON.stringify(request.body);
      // 地点没有底图。
      const { figure, outfit, hair, assumedOrigin, ...place } = ENGLISH;
      const answer = asked.includes('三视图') ? ENGLISH : place;
      const refusal = asked.includes(REFUSED) ? { realPerson: REFUSED, key: [] } : {};
      const blocked = asked.includes(BLOCKED)
        ? { key: [...ENGLISH.key, part(BLOCKED, FILTERED)] }
        : {};
      return { text: JSON.stringify({ ...answer, ...blocked, ...refusal }) };
    }
    if (model.includes('very-slow')) return { text: READY, delayMs: 8000 };
    if (model.includes('slow')) return { text: READY, delayMs: 1500 };
    return { text: READY };
  };

export async function startTextProviders() {
  const providers = await Promise.all(
    PROTOCOLS.map(async (protocol) => {
      const provider = await startTextProvider(protocol, portOf(protocol));
      provider.respondWith(answerAs(protocol));
      return provider;
    }),
  );
  return () => Promise.all(providers.map((provider) => provider.stop()));
}
