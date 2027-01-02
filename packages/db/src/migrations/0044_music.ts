import { type Kysely, sql } from 'kysely';

/**
 * 出歌、出配乐，给歌对歌词、分人声，见 ADR 0040。都是任务表里的任务，属于作品，不属于哪个镜头。
 *
 * 选用就是在 musics 里加一段，指着任务的同一个文件。歌词的时间跟着声音文件走，所以候选和选用之后是同一份。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table providers
      drop constraint providers_protocol_check,
      add constraint providers_protocol_check check (protocol in
        ('openai', 'anthropic', 'bedrock', 'sand_ai', 'self_hosted_magi', 'self_hosted_h3', 'self_hosted_h3_image',
         'minimax', 'self_hosted_yue2', 'self_hosted_stable_audio')),
      drop constraint providers_auth_of_protocol,
      add constraint providers_auth_of_protocol check (
        case
          when protocol = 'openai' then auth in ('bearer', 'none')
          when protocol = 'anthropic' then auth in ('x_api_key', 'bearer', 'none')
          when protocol like 'self\\_hosted\\_%' then auth in ('bearer', 'none')
          else auth in ('aws', 'bearer')
        end)`.execute(db);
  await sql`drop index providers_one_per_video_protocol`.execute(db);
  await sql`
    create unique index providers_one_per_video_protocol on providers (protocol)
      where protocol in ('sand_ai', 'self_hosted_magi', 'self_hosted_h3', 'self_hosted_h3_image', 'minimax',
        'self_hosted_yue2', 'self_hosted_stable_audio')`.execute(db);

  await sql`
    alter table jobs
      -- 对歌词、分人声的是哪一段。那一段删掉了，记录还在。
      add column music_id uuid,
      add foreign key (work_id, music_id) references musics (work_id, id)
        on delete set null (music_id),
      add constraint jobs_music_id_check check (music_id is null or kind = 'song_parts'),
      drop constraint jobs_kind_check,
      add constraint jobs_kind_check check (kind in
        ('video', 'speech', 'breakdown', 'image', 'image_prompt', 'voice_sample', 'sound',
         'song', 'score', 'song_parts')),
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
          -- 没有模拟的，也没有编号。
          when kind in ('song', 'score', 'song_parts')
            then script_episode_id is null and text_model_id is null and shot_number is null
              and segment_id is null and shot_id is null and line_id is null
              and not simulated and provider_id is not null and provider_job_id is null
              and status <> 'submitted'
          else script_episode_id is null and text_model_id is null and shot_number is not null
        end
      )`.execute(db);
  await sql`
    create function refuse_change_of_music() returns trigger language plpgsql as $$
    begin
      -- 删掉那一段音乐时由外键清空，别的改动都不行。
      if new.music_id is not null and new.music_id is distinct from old.music_id then
        raise exception '任务是给哪一段音乐做的，不能改';
      end if;
      return new;
    end $$`.execute(db);
  await sql`
    create trigger refuse_change_of_music before update of music_id
      on jobs for each row execute function refuse_change_of_music()`.execute(db);
  // 同一段同时只对一次。
  await sql`
    create unique index jobs_one_pending_song_parts on jobs (music_id)
      where kind = 'song_parts' and status in
        ('queued', 'submitting', 'unknown', 'downloading', 'download_failed')`.execute(db);
  await sql`create index jobs_music on jobs (music_id) where music_id is not null`.execute(db);

  await sql`
    alter table musics
      add column job_id uuid unique,
      add foreign key (work_id, job_id) references jobs (work_id, id)`.execute(db);

  await sql`
    create table song_details (
      media_id uuid primary key,
      work_id uuid not null,
      lyrics text not null,
      -- 每句每字几时唱、拍点和听写，类型是 SongTiming。没有对成的为 null，原因在 problem 里。
      timing jsonb check (jsonb_typeof(timing) = 'object'),
      problem text not null default '',
      -- 歌本身要告诉主人的，例如没有唱完。再对一次歌词也不变。
      notes text not null default '',
      -- 分出来的两条，要么都有，要么都没有。
      vocals_id uuid,
      accompaniment_id uuid,
      updated_at timestamptz not null default now(),
      check ((vocals_id is null) = (accompaniment_id is null)),
      foreign key (work_id, media_id) references media_files (work_id, id) on delete cascade,
      foreign key (work_id, vocals_id) references media_files (work_id, id),
      foreign key (work_id, accompaniment_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`create index song_details_vocals on song_details (vocals_id)`.execute(db);
  await sql`create index song_details_accompaniment on song_details (accompaniment_id)`.execute(db);
  await sql`create index song_details_work on song_details (work_id)`.execute(db);
  await sql`
    select watch_changes('song_details'::regclass, 'jobs',
      'select work_id as work, null as episode from changed')`.execute(db);
  // 都是后台从收回来的结果里写的，归档之后照样写。
  await sql`select guard_work('song_details'::regclass, 'false', 'false', 'false')`.execute(db);

  // 认法和程序的 findPaid 一样，见迁移 0042。
  await sql`
    create or replace function is_on_own_machine(
      kind text, model text, text_model_id uuid, provider_id uuid, cents integer
    ) returns boolean language sql stable as $$
      select cents = 0 and text_model_id is null and exists (
        select from providers
          where providers.id = provider_id and coalesce(providers.base_url, '') <> ''
            and providers.protocol = case
              when kind in ('video', 'sound') then case model
                when 'self-hosted-magi-2' then 'self_hosted_magi'
                when 'self-hosted-fasth3' then 'self_hosted_h3'
                when 'self-hosted-h3' then 'self_hosted_h3'
              end
              when kind = 'image' and model = 'self-hosted-h3-image' then 'self_hosted_h3_image'
              when kind in ('song', 'song_parts') and model = 'self-hosted-yue2'
                then 'self_hosted_yue2'
              when kind = 'score' and model = 'self-hosted-stable-audio'
                then 'self_hosted_stable_audio'
            end
      )
    $$`.execute(db);
}
