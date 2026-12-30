import { type Kysely, sql } from 'kysely';
import type { Database } from '../schema.ts';

/** 有的图片模型会自己改写提示词，关不掉。改成了什么存在这里，给主人看。 */
export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    alter table jobs add column revised_prompt text,
      add constraint jobs_revised_prompt_check check (revised_prompt is null or kind = 'image')
  `.execute(db);
}
