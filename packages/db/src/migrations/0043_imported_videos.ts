import { type Kysely, sql } from 'kysely';

/**
 * 在别处做好、导进来的视频，见 ADR 0038。它是一个成功的视频任务，没有请谁生成，所以没有生成方式，也没有供应商。
 *
 * agent 也能导入，不用批准：模型是 imported、没有供应商、一分钱不记，三样都对才放行。别的照旧，见 0042。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table jobs
      drop constraint jobs_video_mode,
      add constraint jobs_video_mode check (
        case
          when kind = 'video' and model = 'imported' then video_mode is null
          when kind = 'video' then video_mode is not null and video_mode in ('batch', 'realtime')
          else video_mode is null
        end),
      add constraint jobs_imported_check check (model <> 'imported' or (
        -- 镜头和段后来删掉了，记录还在，所以不要求有段。
        kind = 'video' and status = 'succeeded' and not simulated
          and provider_id is null and provider_job_id is null and approval_id is null
          and estimated_cents = 0 and cost_cents = 0))`.execute(db);
  await sql`
    create or replace function require_approval_of_agent() returns trigger language plpgsql as $$
    begin
      if new.simulated or new.agent_activity_id is null or new.approval_id is not null then
        return new;
      end if;
      -- 它自己拆的剧本没有花钱。
      if new.kind = 'breakdown' and new.text_model_id is null and new.provider_id is null
        and new.estimated_cents = 0 and new.cost_cents = 0
      then
        return new;
      end if;
      -- 导进来的视频也没有。别的几样由 jobs_imported_check 查。
      if new.kind = 'video' and new.model = 'imported' and new.provider_id is null
        and new.text_model_id is null and new.estimated_cents = 0 and new.cost_cents = 0
      then
        return new;
      end if;
      if is_on_own_machine(
        new.kind, new.model, new.text_model_id, new.provider_id,
        greatest(new.estimated_cents, new.cost_cents)
      ) then
        return new;
      end if;
      raise exception '要花钱的任务没有主人的批准（jobs_agent_needs_approval）'
        using errcode = 'check_violation', constraint = 'jobs_agent_needs_approval', table = 'jobs';
    end $$`.execute(db);
}
