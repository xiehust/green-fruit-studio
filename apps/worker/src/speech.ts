import { transitions } from '@green-fruit/jobs';
import { inspectAudioVideo } from '@green-fruit/media';
import { RejectedError, SPEECH_MODEL, type SpeechInput } from '@green-fruit/models';
import { type Context, type JobRow, messageOf, persist } from './context.ts';

/** 合成一句配音。一次请求就有结果，没有编号，所以途中断开就是状态不明。 */
export async function synthesize({ db, media, speech }: Context, job: JobRow): Promise<void> {
  if (!(await transitions.startSubmitting(db, job.id))) return;
  const { text, voiceId, scenario } = job.input as SpeechInput;
  let result: { audio: Uint8Array; characters: number };
  try {
    result = await speech.synthesize({ jobId: job.id, text, voiceId, scenario });
  } catch (error) {
    const reason = messageOf(error);
    await persist(`任务 ${job.id} 的提交结果`, () =>
      error instanceof RejectedError
        ? transitions.fail(db, job.id, reason)
        : transitions.markUnknown(db, job.id, reason),
    );
    return;
  }

  const cents = SPEECH_MODEL.cents(result.characters);
  const mediaId = crypto.randomUUID();
  try {
    await media.write(mediaId, result.audio);
    const info = await inspectAudioVideo(media.localPath(mediaId));
    const file = { ...info, mediaId, byteSize: result.audio.byteLength };
    await persist(`任务 ${job.id} 的配音`, () => transitions.saveSpeech(db, job.id, file, cents));
  } catch (error) {
    const reason = `配音没有保存下来：${messageOf(error)}`;
    await persist(`任务 ${job.id} 的费用`, () => transitions.loseResult(db, job.id, reason, cents));
  }
}
