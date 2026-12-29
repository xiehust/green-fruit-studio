import { type Kysely, sql } from 'kysely';

/** 出图和整理图片提示词的任务，它们各用哪个模型，以及参考图是什么时候放上去的。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 这两种任务属于一个造型或地点。造型和地点删除后变成空，任务、花费和图片都留着。
  await sql`
    alter table jobs
      add column look_id uuid,
      add column location_id uuid,
      add column image_target text check (image_target in ('sheet', 'wide', 'other')),
      add foreign key (work_id, look_id) references looks (work_id, id)
        on delete set null (look_id),
      add foreign key (work_id, location_id) references locations (work_id, id)
        on delete set null (location_id),
      drop constraint jobs_kind_check,
      add constraint jobs_kind_check
        check (kind in ('video', 'speech', 'breakdown', 'image', 'image_prompt')),
      drop constraint jobs_breakdown_check,
      add constraint jobs_belongs_check check (
        case
          when kind = 'breakdown'
            then script_episode_id is not null and shot_number is null
              and segment_id is null and shot_id is null and line_id is null
              and (text_model_id is null) = simulated
              and status in ('queued', 'submitting', 'succeeded', 'failed', 'cancelled')
          when kind in ('image', 'image_prompt')
            then script_episode_id is null and shot_number is null
              and segment_id is null and shot_id is null and line_id is null
          else script_episode_id is null and text_model_id is null and shot_number is not null
        end
      ),
      add constraint jobs_image_check check (
        case
          when kind = 'image'
            then image_target is not null and text_model_id is null
              and (provider_id is null) = simulated
              and num_nonnulls(look_id, location_id) <= 1
              and (look_id is null or image_target = 'sheet')
              and (location_id is null or image_target <> 'sheet')
          -- 和拆剧本一样，一次请求就有结果，只花几分钱，所以没有“状态不明”。
          when kind = 'image_prompt'
            then image_target is null and text_model_id is not null and not simulated
              and num_nonnulls(look_id, location_id) <= 1
              and status in ('queued', 'submitting', 'succeeded', 'failed', 'cancelled')
          else image_target is null and look_id is null and location_id is null
        end
      )`.execute(db);
  // 一次点击就把提示词和图片一起提交：图片等提示词整理好，把实际要发的内容写进 final_input 才能开始。
  await sql`
    alter table jobs
      add column prompt_job_id uuid,
      add column final_input jsonb,
      -- 供应商太忙（503）拒绝过几次。官方没有写收不收费，所以每一次都可能扣了。
      add column busy_refusals integer not null default 0 check (busy_refusals >= 0),
      -- 从什么时候起一直交不上去，例如限流。太久了就不再试。
      add column refused_since timestamptz,
      add foreign key (work_id, prompt_job_id) references jobs (work_id, id),
      add constraint jobs_prompt_check check (
        case
          when prompt_job_id is null then final_input is null
          else kind = 'image'
            and (final_input is not null or status in ('queued', 'failed', 'cancelled'))
        end
      )`.execute(db);
  await sql`
    create index jobs_waiting_for_prompt on jobs (prompt_job_id)
      where prompt_job_id is not null`.execute(db);
  await sql`
    create trigger refuse_change_of_prompt_job before update of prompt_job_id
      on jobs for each row execute function refuse_change()`.execute(db);
  await sql`
    create trigger refuse_change_of_final_input before update of final_input
      on jobs for each row when (old.final_input is not null)
      execute function refuse_change()`.execute(db);
  await sql`create index jobs_look on jobs (look_id)`.execute(db);
  await sql`create index jobs_location on jobs (location_id)`.execute(db);
  // 同时只整理一次，避免两个页面各点一次就花两份钱。
  await sql`
    create unique index jobs_one_pending_image_prompt on jobs (coalesce(look_id, location_id))
      where kind = 'image_prompt' and status in ('queued', 'submitting')`.execute(db);
  await sql`
    create trigger refuse_change_of_image_target before update of image_target
      on jobs for each row execute function refuse_change()`.execute(db);

  await sql`
    alter table simulated_requests
      drop constraint simulated_requests_kind_check,
      add constraint simulated_requests_kind_check check (kind in ('video', 'speech', 'image'))
  `.execute(db);

  // 图片模型的编号由程序里的列表决定，见 @green-fruit/models 的 IMAGE_MODELS，所以不限定取值。
  await sql`
    alter table purpose_models
      drop constraint purpose_models_purpose_check,
      add constraint purpose_models_purpose_check check (purpose in ('split_script', 'image_prompt', 'look_image', 'location_image')),
      add column provider_id uuid references providers (id),
      add column image_model text,
      add constraint purpose_models_image_check check (
        (provider_id is null) = (image_model is null)
        and case when purpose in ('look_image', 'location_image') then model_id is null else image_model is null end)
  `.execute(db);
  await sql`create index purpose_models_provider on purpose_models (provider_id)`.execute(db);
  await sql`
    insert into purpose_models (purpose, save_id)
      select purpose, uuidv7()
      from unnest(array['image_prompt', 'look_image', 'location_image']) as purpose`.execute(db);

  // 换回以前出的图时，图片还是原来那张，所以要另外记下是什么时候放上去的，首页才看得到这次改动。
  await sql`alter table reference_images add column placed_at timestamptz`.execute(db);
  await sql`
    update reference_images set placed_at = media_files.created_at
    from media_files where media_files.id = reference_images.media_id`.execute(db);
  await sql`
    alter table reference_images
      alter column placed_at set default now(),
      alter column placed_at set not null`.execute(db);
}
