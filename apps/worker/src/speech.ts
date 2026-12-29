import { transitions } from '@green-fruit/jobs';
import { RejectedError, SPEECH_MODEL, type SpeechInput } from '@green-fruit/models';
import { type Context, type JobRow, messageOf, persist } from './context.ts';
import { findReceived, saveResult } from './results.ts';

/**
 * 合成一句配音。一次请求就有结果，没有编号，所以途中断开就是状态不明，拿到的结果也只有这一份：
 * 先结算并原样存进数据库，再写文件和检查。以后的图片接口也没有编号，照这样写。
 */
export async function synthesize(context: Context, job: JobRow): Promise<void> {
  const { db, speech } = context;
  if (!(await transitions.startSubmitting(db, job.id))) return;
  const sent = { ...job, status: 'submitting' as const };
  const { text, voiceId, scenario } = job.input as SpeechInput;
  let result: Awaited<ReturnType<typeof speech.synthesize>>;
  try {
    result = await speech.synthesize({ jobId: job.id, text, voiceId, scenario });
  } catch (error) {
    const reason = messageOf(error);
    await persist(`任务 ${job.id} 的提交结果`, () =>
      error instanceof RejectedError
        ? transitions.fail(db, sent, reason)
        : transitions.markUnknown(db, job.id, reason),
    );
    return;
  }

  // 供应商没有给用量时按提交的文字算，计费规则是公开的，不能因此丢掉结果。
  const characters = result.characters > 0 ? result.characters : SPEECH_MODEL.characters(text);
  const received = await persist(`任务 ${job.id} 的配音`, () =>
    transitions.receiveResult(
      db,
      job.id,
      result.audio,
      SPEECH_MODEL.cents(characters),
      result.durationMs,
    ),
  );
  if (!received) return;
  await saveResult(
    context,
    { ...job, status: 'downloading', attempts: 0 },
    {
      open: async () => ({ content: result.audio, bytes: null }),
      expectedMs: result.durationMs,
    },
  );
}

/** 上次没有保存好的配音，用数据库里留着的内容接着保存。 */
export async function resumeSpeech(context: Context, job: JobRow): Promise<void> {
  const received = await findReceived(context, job);
  if (received) return saveResult(context, job, received);
  await transitions.failDownload(context.db, job, '收到的内容找不到了');
}
