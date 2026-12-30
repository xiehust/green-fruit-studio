import { type Kysely, sql } from 'kysely';

/**
 * 镜头多一份英文的拍摄说明：动作和要有的声音，还有写的时候看着的中文，中文后来改了才知道对不上。没有写的为 null。
 *
 * 没有台词的视频，成片里默认放它自己的声音，所以要知道里面有没有人说话、是不是全是静音。null 是还没有听过；以前的视频
 * 后台会重新听一遍。
 *
 * 裁过的镜头以前总是带着“不放视频自己的声音”，那是默认的，不是主人关掉的，改成照默认的来。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table shots add column english jsonb check (jsonb_typeof(english) = 'object')
  `.execute(db);
  await sql`
    alter table heard_voices
      add column talk_ms integer check (talk_ms >= 0),
      add column is_silent boolean not null default false
  `.execute(db);
  await sql`
    update final_cuts set settings = jsonb_set(settings, '{shots}', (
      select coalesce(jsonb_agg(
        case when cut -> 'ownSound' = 'false'::jsonb
          then jsonb_set(cut, '{ownSound}', 'null'::jsonb) else cut end
        order by position), '[]'::jsonb)
      from jsonb_array_elements(settings -> 'shots') with ordinality as one (cut, position)))
    where jsonb_typeof(settings -> 'shots') = 'array'`.execute(db);
  // 以前叠着的都照原来那么响，不会因为有了新的设置就变小。
  await sql`
    update final_cuts set settings = settings || '{"ownSoundVolume": 100}'::jsonb
    where settings @> '{"shots": [{"ownSound": true}]}'::jsonb`.execute(db);
}
