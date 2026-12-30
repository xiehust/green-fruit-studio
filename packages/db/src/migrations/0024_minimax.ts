import { type Kysely, sql } from 'kysely';

/** MiniMax：一家供应商，分国内站和国际站，现在用来配音。另有一种任务：做音色的试听。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table providers drop constraint providers_protocol_check,
      add constraint providers_protocol_check check (protocol in
        ('openai', 'anthropic', 'bedrock', 'sand_ai', 'self_hosted_magi', 'minimax'))
  `.execute(db);
  // 站点存在 region 里。原来的约束没有起名字，按内容找出来换掉。
  await sql`
    do $$
    declare old text;
    begin
      select conname into strict old from pg_constraint
        where conrelid = 'providers'::regclass and contype = 'c'
          and pg_get_constraintdef(oid) like '%region IS NOT NULL%';
      execute format('alter table providers drop constraint %I', old);
    end $$`.execute(db);
  await sql`
    alter table providers
      add constraint providers_region_check check (
        (protocol in ('bedrock', 'minimax')) = (region is not null)
        and (protocol <> 'minimax' or region in ('cn', 'intl'))),
      add constraint providers_minimax_auth_check check (protocol <> 'minimax' or auth = 'bearer')
  `.execute(db);
  // 模型写在程序里的，每种只有一个供应商，这样一个模型用谁的密钥没有歧义。
  await sql`drop index providers_one_per_video_protocol`.execute(db);
  await sql`
    create unique index providers_one_per_video_protocol on providers (protocol)
      where protocol in ('sand_ai', 'self_hosted_magi', 'minimax')`.execute(db);

  // 试听只属于一部作品，花的是它的预算，不属于任何镜头。做好之后全部作品共用。
  await sql`
    alter table jobs
      drop constraint jobs_kind_check,
      add constraint jobs_kind_check
        check (kind in ('video', 'speech', 'breakdown', 'image', 'image_prompt', 'voice_sample')),
      drop constraint jobs_belongs_check,
      add constraint jobs_belongs_check check (
        case
          when kind = 'breakdown'
            then script_episode_id is not null and shot_number is null
              and segment_id is null and shot_id is null and line_id is null
              and case
                when text_model_id is not null then not simulated
                else simulated or (agent_activity_id is not null and estimated_cents = 0)
              end
              and status in ('queued', 'submitting', 'succeeded', 'failed', 'cancelled')
          when kind in ('image', 'image_prompt')
            then script_episode_id is null and shot_number is null
              and segment_id is null and shot_id is null and line_id is null
          when kind = 'voice_sample'
            then script_episode_id is null and text_model_id is null and shot_number is null
              and segment_id is null and shot_id is null and line_id is null
              and not simulated and provider_id is not null and input ->> 'voiceId' is not null
          else script_episode_id is null and text_model_id is null and shot_number is not null
        end
      )`.execute(db);
  // 一个音色同时只做一次，不管在哪部作品里点的。
  await sql`
    create unique index jobs_one_pending_voice_sample on jobs ((input ->> 'voiceId'))
      where kind = 'voice_sample' and status in
        ('queued', 'submitting', 'unknown', 'downloading', 'download_failed')`.execute(db);
  await sql`
    create index jobs_voice_samples on jobs ((input ->> 'voiceId'), created_at)
      where kind = 'voice_sample' and status = 'succeeded'`.execute(db);
}
