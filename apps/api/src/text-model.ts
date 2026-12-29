import type { Database } from '@green-fruit/db';
import { type TextModelChoice, TextModelError } from '@green-fruit/models';
import { SIMULATED_TEXT_MODEL } from '@green-fruit/models/simulated-text';
import { openTextModel, type TextRuntime } from '@green-fruit/models/text';
import { PURPOSE_FOLLOWS, type TextPurpose } from '@green-fruit/shared';
import type { Kysely } from 'kysely';

export type ChosenTextModel = TextModelChoice & {
  /** 现在用不了的原因。 */
  problem: string | null;
};

/**
 * 一个用途现在用哪个文字模型。主人还没有选时用模拟的，只按格式拆；选了但用不了时说明原因，
 * 不悄悄换成模拟的。
 */
export async function chooseTextModel(
  db: Kysely<Database>,
  runtime: TextRuntime,
  purpose: TextPurpose = 'split_script',
): Promise<ChosenTextModel> {
  const row = await readChosen(db, purpose);
  const follows = PURPOSE_FOLLOWS[purpose];
  // 没有单独选的，跟着另一个用途。
  if (!row && follows) return chooseTextModel(db, runtime, follows);
  if (!row) return { ...SIMULATED_TEXT_MODEL, problem: null };
  const problem = await openTextModel(db, runtime, row.id).then(
    () => null,
    (error) => {
      if (error instanceof TextModelError) return error.hint;
      throw error;
    },
  );
  const { input, output } = row;
  return {
    id: row.id,
    model: row.name,
    label: `${row.provider} · ${row.name}`,
    simulated: false,
    price:
      input !== null && output !== null
        ? { inputPerMillionCents: input, outputPerMillionCents: output }
        : null,
    problem,
  };
}

const readChosen = (db: Kysely<Database>, purpose: TextPurpose) =>
  db
    .selectFrom('purpose_models as purpose')
    .innerJoin('text_models as model', 'model.id', 'purpose.model_id')
    .innerJoin('providers', 'providers.id', 'model.provider_id')
    .select(['model.id', 'model.name', 'providers.name as provider'])
    .select(['model.input_per_million_cents as input', 'model.output_per_million_cents as output'])
    .where('purpose.purpose', '=', purpose)
    .executeTakeFirst();
