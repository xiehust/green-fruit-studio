import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { serve } from './serve.ts';

// 主密钥和放行的地址，和接口服务用同一份配置。
await serve(modelRuntimeFromEnv());
