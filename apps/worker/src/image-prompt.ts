import { concludeImagePrompt, transitions } from '@green-fruit/jobs';
import {
  checkImagePrompt,
  type ImagePromptInput,
  shortenRequest,
  type TextModel,
} from '@green-fruit/models';
import { ask, usableUsage } from './breakdown.ts';
import { type Context, type JobRow, persist } from './context.ts';

/**
 * 请语言模型把中文的描述整理成英文提示词。回答先存下再核对。要紧的写得太长、图片模型看不到时，请它缩短一次；
 * 别的不合格就告诉主人，不自动重问，因为主人就在旁边等着，也可以自己写。
 */
export async function writeImagePrompt(
  { db }: Pick<Context, 'db'>,
  job: JobRow,
  model: TextModel,
): Promise<void> {
  if (!(await transitions.startSubmitting(db, job.id))) return;
  const input = job.input as ImagePromptInput;

  /** 问一次并存下。返回没有留下回答的原因，或者要怎样再问一次。 */
  async function once(number: number, request: ImagePromptInput['request']) {
    const answer = await ask(model, request);
    if ('unanswered' in answer) return { unanswered: answer.unanswered, again: null };
    const { raw, value, failure } = answer;
    const { usage, note } = usableUsage(job.id, request, answer.usage);
    const written = value === undefined ? null : checkImagePrompt(input, value);
    const problem = !written
      ? '输出不是合法的 JSON'
      : 'problem' in written
        ? written.problem
        : null;
    const problems = failure ? [failure] : problem ? [problem] : [];
    await persist(`任务 ${job.id} 的回答`, () =>
      transitions.saveAnswer(db, job.id, { number, raw, value, problems, failure, usage, note }),
    );
    const tooLong = written && 'tooLong' in written ? written.tooLong : undefined;
    return {
      unanswered: null,
      again: tooLong && !failure ? shortenRequest(input, value, tooLong) : null,
    };
  }

  const first = await once(1, input.request);
  const { unanswered } = first.again ? await once(2, first.again) : first;
  await persist(`任务 ${job.id} 的提示词`, () => concludeImagePrompt(db, job.id, unanswered), {
    onlyWhileUnavailable: true,
  });
}
