import { type Kysely, sql } from 'kysely';

/** 作品和生成段选哪个视频模型，视频供应商，以及已经上传给供应商的素材。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 编号由程序里的模型列表决定，见 @green-fruit/models 的 VIDEO_MODELS，所以这里不限定取值。
  await sql`
    alter table works add column video_model text not null default 'simulated:MiniMax-H3'
  `.execute(db);
  // 为空表示用作品的默认模型。
  await sql`alter table segments add column video_model text`.execute(db);

  // 视频供应商也存在 providers 里：密钥的加密、停用和版本都一样。它的地址是固定的，由程序写入。
  await sql`alter table providers drop constraint providers_protocol_check`.execute(db);
  await sql`
    alter table providers add constraint providers_protocol_check
      check (protocol in ('openai', 'anthropic', 'bedrock', 'sand_ai'))`.execute(db);
  await sql`
    alter table providers add constraint providers_video_auth_check
      check (protocol <> 'sand_ai' or auth = 'bearer')`.execute(db);
  // 每种视频接口只有一个供应商，这样一个模型用谁的密钥没有歧义。
  await sql`
    create unique index providers_one_per_video_protocol on providers (protocol)
      where protocol = 'sand_ai'`.execute(db);

  // 真实任务是用哪个供应商提交的，之后只用它的密钥查询和下载。模拟的为空。
  // 不级联删除，所以用过的供应商只能停用。
  await sql`
    alter table jobs add column provider_id uuid references providers (id),
      add constraint jobs_simulated_without_provider check (not simulated or provider_id is null)
  `.execute(db);
  await sql`create index jobs_provider on jobs (provider_id)`.execute(db);

  // 默认的生成方式。批量便宜，但不保证什么时候好。模型没有批量时，这个设置不起作用。
  await sql`
    alter table works add column video_mode text not null default 'batch'
      check (video_mode in ('batch', 'realtime'))`.execute(db);
  await sql`alter table jobs add column video_mode text`.execute(db);
  await sql`update jobs set video_mode = 'realtime' where kind = 'video'`.execute(db);
  await sql`
    alter table jobs
      add constraint jobs_video_mode check (
        case when kind = 'video' then video_mode is not null and video_mode in ('batch', 'realtime')
          else video_mode is null end),
      -- 最晚到什么时候。到时没有做完就算过期，不收费。
      add column expires_at timestamptz,
      -- 过了这个时间，供应商一定早就有结论了。在这之前没有扣费，不等于以后不会扣。
      add column overdue_at timestamptz,
      -- 由人结束的时间。供应商没有取消接口，之后仍可能有结果，所以要能接着查。
      add column stopped_at timestamptz,
      -- 编号是人填的，可能填错，所以查询时要证明是同一个任务，结束之后也能改填。
      add column claimed boolean not null default false,
      -- 供应商保证重复提交只算一次时，在这之前可以自动再交。只有“提交中”才有。
      add column resubmit_until timestamptz,
      -- 提交时用的是哪个账户的密钥。换了账户就查不到这个任务，重复提交也会算两次。
      add column vendor_account text,
      add constraint jobs_resubmit check (
        resubmit_until is null or (status = 'submitting' and vendor_account is not null)),
      drop constraint jobs_provider_status_check,
      add constraint jobs_provider_status_check
        check (provider_status in ('queued', 'running', 'paused'))`.execute(db);
  // 用哪个供应商、哪种方式，也是提交时定下的，之后不能改。
  await sql`
    create trigger refuse_change_of_vendor before update of provider_id, video_mode
      on jobs for each row execute function refuse_change()`.execute(db);

  // 上传过的素材重复使用：同一张定稿图会用在很多镜头里，而上传次数有限。
  // 供应商那边随时可能清掉，清掉了就重新上传，所以这里只是缓存，不算引用，可以跟着一起删。
  await sql`
    create table vendor_assets (
      provider_id uuid not null references providers (id) on delete cascade,
      media_id uuid not null references media_files (id) on delete cascade,
      asset_id text not null,
      created_at timestamptz not null default now(),
      primary key (provider_id, media_id)
    )`.execute(db);
  await sql`create index vendor_assets_media on vendor_assets (media_id)`.execute(db);
}
