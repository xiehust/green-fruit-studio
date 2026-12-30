import { type Kysely, sql } from 'kysely';

/**
 * 出图不再用 Bedrock，也不用先请语言模型整理英文。选过 Bedrock 的不动，网页会请主人重新选；以前出好的图、任务和
 * 花费都留着。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 网页上没有这个用途了。留着的话，当时选的语言模型和它的供应商就删不掉。
  await sql`delete from purpose_models where purpose = 'image_prompt'`.execute(db);
  // 只有 Bedrock 才有“供应商太忙，再试一次”，批准了也做不了。
  await sql`
    update agent_approvals
    set status = 'void', decided_at = now(), reason = '这个图片模型已经不能用了，不能再试'
    where status = 'pending' and kind = 'retry'`.execute(db);
}
