import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { serve } from '../apps/worker/src/serve.ts';
import { fakeBedrock } from './text-providers.ts';

/** 和真的后台任务进程一样，只是把 Amazon Bedrock 换成假的，见 api.ts。 */
await serve({ ...modelRuntimeFromEnv(), bedrock: fakeBedrock() });
