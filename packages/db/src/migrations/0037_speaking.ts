import { type Kysely, sql } from 'kysely';

/**
 * 有台词的镜头怎么拍，见 ADR 0032：own 是不配音，画面和声音一次拍出来，照角色的标准音说；dubbed 是照配好的音拍。作品
 * 定默认的，一段可以另选，null 是照作品的。能不能照标准音说，还要看模型和写齐了没有，不够时照旧用配音，所以以前的作品也
 * 用新的默认。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table works add column speaking text not null default 'own'
      check (speaking in ('own', 'dubbed'))`.execute(db);
  await sql`
    alter table segments add column speaking text check (speaking in ('own', 'dubbed'))`.execute(
    db,
  );
}
