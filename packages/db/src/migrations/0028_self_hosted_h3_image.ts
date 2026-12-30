import { type Kysely, sql } from 'kysely';

/** 自己部署的 H3-Image 出图：和做视频的是两个服务，各填各的地址；地址由人填，密钥可以没有，整个 studio 只有一个。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table providers
      drop constraint providers_protocol_check,
      add constraint providers_protocol_check check (protocol in
        ('openai', 'anthropic', 'bedrock', 'sand_ai', 'self_hosted_magi', 'self_hosted_h3', 'self_hosted_h3_image', 'minimax')),
      drop constraint providers_auth_of_protocol,
      add constraint providers_auth_of_protocol check (
        case protocol
          when 'openai' then auth in ('bearer', 'none')
          when 'anthropic' then auth in ('x_api_key', 'bearer', 'none')
          when 'self_hosted_magi' then auth in ('bearer', 'none')
          when 'self_hosted_h3' then auth in ('bearer', 'none')
          when 'self_hosted_h3_image' then auth in ('bearer', 'none')
          else auth in ('aws', 'bearer')
        end)`.execute(db);
  await sql`drop index providers_one_per_video_protocol`.execute(db);
  await sql`
    create unique index providers_one_per_video_protocol on providers (protocol)
      where protocol in ('sand_ai', 'self_hosted_magi', 'self_hosted_h3', 'self_hosted_h3_image', 'minimax')`.execute(
    db,
  );
}
