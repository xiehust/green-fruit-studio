import { concludeImagePrompt, transitions, type UnansweredRequest } from '@green-fruit/jobs';
import { checkImagePrompt, type ImagePromptInput, type TextModel } from '@green-fruit/models';
import { ask, usableUsage } from './breakdown.ts';
import { type Context, type JobRow, persist } from './context.ts';

/**
 * 请文字模型把中文的描述整理成英文提示词。只问一次：回答先存下再核对，不合格就告诉主人，不自动重问，
 * 因为主人就在旁边等着，也可以自己写。
 */
export async function writeImagePrompt(
  { db }: Pick<Context, 'db'>,
  job: JobRow,
  model: TextModel,
): Promise<void> {
  if (!(await transitions.startSubmitting(db, job.id))) return;
  const input = job.input as ImagePromptInput;
  const { request } = input;
  const answer = await ask(model, request);
  let unanswered: UnansweredRequest | null = null;
  if ('unanswered' in answer) unanswered = answer.unanswered;
  else {
    const { raw, value, failure } = answer;
    const { usage, note } = usableUsage(job.id, request, answer.usage);
    const written = value === undefined ? null : checkImagePrompt(input, value);
    const problems = failure
      ? [failure]
      : !written
        ? ['输出不是合法的 JSON']
        : 'problem' in written
          ? [written.problem]
          : [];
    await persist(`任务 ${job.id} 的回答`, () =>
      transitions.saveAnswer(db, job.id, { number: 1, raw, value, problems, failure, usage, note }),
    );
  }
  await persist(`任务 ${job.id} 的提示词`, () => concludeImagePrompt(db, job.id, unanswered), {
    onlyWhileUnavailable: true,
  });
}
