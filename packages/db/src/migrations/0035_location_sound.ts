import { type Kysely, sql } from 'kysely';

/**
 * 现场声和环境声，见 ADR 0030。都是任务表里的一种任务：现场声记着给哪个视频做，环境声记着是哪个地点的。
 *
 * 地点多一项用英文写的“听得到什么”，作品多一个“拍好自动补现场声”的开关，平常是关的。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table locations add column sound text not null default ''`.execute(db);
  // 从什么时候起，新拍好的自动补。关着的为 null。
  await sql`alter table works add column fills_sound_since timestamptz`.execute(db);
  await sql`
    alter table jobs
      add column source_job_id uuid,
      add foreign key (work_id, source_job_id) references jobs (work_id, id),
      drop constraint jobs_kind_check,
      add constraint jobs_kind_check check (kind in
        ('video', 'speech', 'breakdown', 'image', 'image_prompt', 'voice_sample', 'sound')),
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
          -- 现场声属于一段，环境声属于一个地点。镜头或地点后来删掉了，记录还在。
          when kind = 'sound'
            then script_episode_id is null and text_model_id is null and line_id is null
              and not simulated and provider_id is not null
              and (source_job_id is null) = (shot_number is null)
              and (source_job_id is not null or (segment_id is null and shot_id is null))
              and (source_job_id is null or location_id is null)
          else script_episode_id is null and text_model_id is null and shot_number is not null
        end
      ),
      add constraint jobs_source_check check (source_job_id is null or kind = 'sound'),
      drop constraint jobs_image_check,
      add constraint jobs_image_check check (
        case
          when kind = 'image'
            then image_target is not null and text_model_id is null
              and (provider_id is null) = simulated
              and num_nonnulls(look_id, location_id) <= 1
              and (look_id is null or image_target = 'sheet')
              and (location_id is null or image_target <> 'sheet')
          when kind = 'image_prompt'
            then image_target is null and text_model_id is not null and not simulated
              and num_nonnulls(look_id, location_id) <= 1
              and status in ('queued', 'submitting', 'succeeded', 'failed', 'cancelled')
          when kind = 'sound' then image_target is null and look_id is null
          else image_target is null and look_id is null and location_id is null
        end
      ),
      -- 和视频一样，靠编号查询和下载。
      add constraint jobs_sound_has_number check (kind <> 'sound'
        or status not in ('submitted', 'downloading', 'download_failed')
        or provider_job_id is not null)`.execute(db);
  await sql`
    create trigger refuse_change_of_source before update of source_job_id
      on jobs for each row execute function refuse_change()`.execute(db);
  // 同一个视频、同一个地点同时只做一条。
  await sql`
    create unique index jobs_one_pending_sound on jobs (coalesce(source_job_id, location_id))
      where kind = 'sound' and status in
        ('queued', 'submitting', 'submitted', 'unknown', 'downloading', 'download_failed')`.execute(
    db,
  );
  await sql`
    create index jobs_source on jobs (source_job_id) where source_job_id is not null`.execute(db);
}
