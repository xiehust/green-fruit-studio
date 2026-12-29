import { loadConfig } from '../apps/api/src/config.ts';
import { serve } from '../apps/api/src/serve.ts';
import { fakeBedrock } from './text-providers.ts';

/**
 * 和真的接口服务一样，只是把 Amazon Bedrock 换成假的，身份也是假的。
 * 它的地址由区域得出，不能像另外两种接口那样由测试填成本机的。
 */
const config = loadConfig();
config.app.models.bedrock = fakeBedrock();
await serve(config);
