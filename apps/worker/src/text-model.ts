import type { Database } from '@green-fruit/db';
import { TextModelError } from '@green-fruit/models';
import { createSimulatedTextModel, SIMULATED_TEXT_MODEL } from '@green-fruit/models/simulated-text';
import { openTextModel, type TextRuntime } from '@green-fruit/models/text';
import type { Kysely } from 'kysely';
import type { Context } from './context.ts';

/** 按任务里记下的模型打开。提交之后换成了别的模型时不用，因为单价和说明都是按原来的给的。 */
export const textModelOpener =
  ({
    db,
    runtime,
    simulatedDelayMs,
  }: {
    db: Kysely<Database>;
    runtime: TextRuntime;
    simulatedDelayMs: number;
  }): Context['openTextModel'] =>
  async (job) => {
    if (job.simulated && job.model === SIMULATED_TEXT_MODEL.model) {
      return createSimulatedTextModel({ delayMs: simulatedDelayMs });
    }
    if (job.text_model_id) {
      const { model } = await openTextModel(db, runtime, job.text_model_id);
      if (model.label === job.model_label) return model;
    }
    throw new TextModelError(
      'model_not_found',
      `这个任务要用“${job.model_label}”，现在的设置已经改了，请再试一次`,
    );
  };
