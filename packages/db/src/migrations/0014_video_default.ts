import { type Kysely, sql } from 'kysely';

/** 整个 studio 默认的视频模型和生成方式，新建和导入的作品照它来。已有的作品各自存着自己的，不改。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 只有一行。模型的编号由程序里的列表决定，和 works.video_model 一样不限定取值。
  await sql`
    create table video_default (
      only_row boolean primary key default true check (only_row),
      video_model text not null,
      video_mode text not null check (video_mode in ('batch', 'realtime')),
      version integer not null default 1,
      save_id uuid not null
    )`.execute(db);
  // 和以前新作品的默认一样：模拟的，不花钱。
  await sql`
    insert into video_default (video_model, video_mode, save_id)
      values ('simulated:MiniMax-H3', 'batch', uuidv7())`.execute(db);
}
