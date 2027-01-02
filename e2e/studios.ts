import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 端到端测试用的几套 studio，各有自己的数据库、接口服务和后台进程。“拆剧本”用哪个模型，对整个
 * studio 都有效，所以会改它的测试不能和别的共用，否则别人的拆分也会发给那个模型。端口跟着 E2E_PORT 变，
 * 紧跟在后面的几个留给假的供应商（text-providers.ts）。
 */
const port = Number(process.env.E2E_PORT || 4199);
const studioAt = (name: string, offset: number) => ({
  name,
  port: port + offset,
  url: `http://127.0.0.1:${port + offset}`,
  /** 管理员登录后的会话。只对这次测试的临时服务有效，不进仓库。 */
  session: `test-results/${name}-session.json`,
});

/** 大多数测试用它。一直没有选文字模型，用模拟的拆。 */
export const MAIN = studioAt('main', 0);
/** 模型页的测试，会反复换默认模型。 */
export const MODELS = studioAt('models', 10);
/** 用选好的模型拆剧本，供应商在测试进程里，见 script-failure.test.ts。 */
export const SPLITTING = studioAt('splitting', 20);
export const SPLITTING_PROVIDER_PORT = port + 30;
/** 首页看的是全部作品，和别的测试共用会互相影响；它从还没有作品开始测。 */
export const HOME = studioAt('home', 40);
/** 用 MiniMax 出图，和配音用同一个假的供应商，见 images.test.ts。 */
export const IMAGES = studioAt('images', 60);
/** 从还没有选图片模型开始，在网页里选好再出图，见 minimax-images.test.ts。 */
export const PICKING = studioAt('picking', 70);
/** 用自己部署的视频模型，假的 vLLM-Omni 在测试进程里，见 self-hosted.test.ts。 */
export const SELF_HOSTED = studioAt('self_hosted', 80);
export const SELF_HOSTED_PROVIDER_PORT = port + 81;
/** 同一套里的另一台机器，上面是 H3，见 self-hosted-h3.test.ts。 */
export const SELF_HOSTED_H3_PORT = port + 82;
/** 还有一台出图的，见 self-hosted-images.test.ts。 */
export const SELF_HOSTED_IMAGE_PORT = port + 83;
/** 出歌的和出配乐的，见 music.test.ts。 */
export const SELF_HOSTED_SONG_PORT = port + 84;
export const SELF_HOSTED_SCORE_PORT = port + 85;
/** 外面的 agent 连得上的一套：它一让停下，对整个 studio 都有效，所以不和别的共用。 */
export const AGENT = studioAt('agent', 90);
/** 只有这个用户能进的目录，由 server.ts 建好。 */
export const AGENT_DOOR = join(tmpdir(), `gf-e2e-door-${port}`);
export const AGENT_SOCKET = join(AGENT_DOOR, 'agent.sock');
/** 从还没有配音供应商开始，添加之后用真的音色，见 speech.test.ts。 */
export const SPEECH = studioAt('speech', 100);
export const SPEECH_PROVIDER_PORT = port + 101;
export const SPEECH_KEY = 'sk-minimax-e2e-only-7f3a';
/** 网页不用登录的一套。 */
export const OPEN = studioAt('no_sign_in', 110);
/** 接上了真的音色和自部署的 H3，给角色定音色，见 character-voices.test.ts。只用到 H3 的连接，不连机器。 */
export const VOICES = studioAt('voices', 120);
/** 做 MV，音乐机器是本机的假服务，见 mv.test.ts。 */
export const MV = studioAt('mv', 130);
export const MV_SONG_PORT = port + 131;
export const STUDIOS = [
  ...[MAIN, MODELS, SPLITTING, HOME, IMAGES],
  ...[PICKING, SELF_HOSTED, AGENT, SPEECH, OPEN, VOICES, MV],
];

/** 测试文件用 test.use(inStudio(MODELS)) 换到另一套。 */
export const inStudio = ({ url, session }: (typeof STUDIOS)[number]) => ({
  baseURL: url,
  storageState: session,
});
