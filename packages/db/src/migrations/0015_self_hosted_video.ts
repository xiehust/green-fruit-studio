import { type Kysely, sql } from 'kysely';

/** 自己部署的视频模型：地址由人填，密钥可以没有；机器随时可能关掉。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table providers drop constraint providers_protocol_check,
      add constraint providers_protocol_check
        check (protocol in ('openai', 'anthropic', 'bedrock', 'sand_ai', 'self_hosted_magi'))
  `.execute(db);

  // 每种接口能用哪些鉴权方式。原来的约束没有起名字，按内容找出来换掉。
  await sql`
    do $$
    declare old text;
    begin
      select conname into strict old from pg_constraint
        where conrelid = 'providers'::regclass and contype = 'c'
          and pg_get_constraintdef(oid) like '%CASE protocol%';
      execute format('alter table providers drop constraint %I', old);
    end $$`.execute(db);
  await sql`
    alter table providers add constraint providers_auth_of_protocol check (
      case protocol
        when 'openai' then auth in ('bearer', 'none')
        when 'anthropic' then auth in ('x_api_key', 'bearer', 'none')
        when 'self_hosted_magi' then auth in ('bearer', 'none')
        else auth in ('aws', 'bearer')
      end)`.execute(db);

  await sql`drop index providers_one_per_video_protocol`.execute(db);
  await sql`
    create unique index providers_one_per_video_protocol on providers (protocol)
      where protocol in ('sand_ai', 'self_hosted_magi')`.execute(db);

  // 自己部署的机器为什么查不到进展，从什么时候开始。查到一次就清空。
  await sql`
    alter table jobs
      add column stall text check (stall in ('off', 'error', 'missing')),
      add column stalled_since timestamptz,
      -- 机器连续几次说没有这个任务。
      add column missing_times integer not null default 0 check (missing_times >= 0),
      add constraint jobs_stall check ((stall is null) = (stalled_since is null))`.execute(db);
}
