import { type Kysely, sql } from 'kysely';
import { DEFAULT_MIGRATION_TABLE, type Migration, Migrator } from 'kysely/migration';
import * as accountsAndWorks from './migrations/0001_accounts_and_works.ts';
import * as charactersAndLocations from './migrations/0002_characters_and_locations.ts';
import * as episodesAndShots from './migrations/0003_episodes_and_shots.ts';
import * as characterAliases from './migrations/0004_character_aliases.ts';
import * as jobs from './migrations/0005_jobs.ts';
import * as selections from './migrations/0006_selections.ts';
import * as providers from './migrations/0007_providers.ts';
import * as scripts from './migrations/0008_scripts.ts';
import * as videoModels from './migrations/0009_video_models.ts';
import * as home from './migrations/0010_home.ts';
import * as segmentsAndHeldJobs from './migrations/0011_segments_and_held_jobs.ts';
import * as rescripts from './migrations/0012_rescripts.ts';
import * as images from './migrations/0013_images.ts';
import * as videoDefault from './migrations/0014_video_default.ts';
import * as selfHostedVideo from './migrations/0015_self_hosted_video.ts';
import * as changes from './migrations/0016_changes.ts';
import * as agent from './migrations/0017_agent.ts';
import * as withdrawnApprovals from './migrations/0018_withdrawn_approvals.ts';
import * as agentApprovals from './migrations/0019_agent_approvals.ts';
import * as agentAllowances from './migrations/0020_agent_allowances.ts';
import * as heardVoices from './migrations/0021_heard_voices.ts';
import * as finalCuts from './migrations/0022_final_cuts.ts';
import * as exports from './migrations/0023_exports.ts';
import * as minimax from './migrations/0024_minimax.ts';
import * as revisedPrompt from './migrations/0025_revised_prompt.ts';
import * as dropBedrockImages from './migrations/0026_drop_bedrock_images.ts';
import * as selfHostedH3 from './migrations/0027_self_hosted_h3.ts';
import * as selfHostedH3Image from './migrations/0028_self_hosted_h3_image.ts';
import * as pickedSheet from './migrations/0029_picked_sheet.ts';
import * as linePauses from './migrations/0030_line_pauses.ts';
import * as previz from './migrations/0031_previz.ts';
import * as archivedWorks from './migrations/0032_archived_works.ts';
import * as lineDelivery from './migrations/0033_line_delivery.ts';
import * as shotEnglish from './migrations/0034_shot_english.ts';
import * as locationSound from './migrations/0035_location_sound.ts';
import * as characterVoices from './migrations/0036_character_voices.ts';
import * as speaking from './migrations/0037_speaking.ts';
import * as stages from './migrations/0038_stages.ts';
import * as openings from './migrations/0039_openings.ts';
import * as firstFrame from './migrations/0040_first_frame.ts';
import * as animated3d from './migrations/0041_animated_3d.ts';
import * as ownMachine from './migrations/0042_own_machine.ts';
import * as importedVideos from './migrations/0043_imported_videos.ts';
import * as music from './migrations/0044_music.ts';
import * as songCuts from './migrations/0045_song_cuts.ts';
import type { Database } from './schema.ts';

// 只能追加。已经合并的迁移不要改，要调整就写新的一条。几个分支同时在做时，编号先分好，合并的先后不一定
// 和编号一样，所以同时在做的几条不能互相依赖。
const migrations: Record<string, Migration> = {
  '0001_accounts_and_works': accountsAndWorks,
  '0002_characters_and_locations': charactersAndLocations,
  '0003_episodes_and_shots': episodesAndShots,
  '0004_character_aliases': characterAliases,
  '0005_jobs': jobs,
  '0006_selections': selections,
  '0007_providers': providers,
  '0008_scripts': scripts,
  '0009_video_models': videoModels,
  '0010_home': home,
  '0011_segments_and_held_jobs': segmentsAndHeldJobs,
  '0012_rescripts': rescripts,
  '0013_images': images,
  '0014_video_default': videoDefault,
  '0015_self_hosted_video': selfHostedVideo,
  '0016_changes': changes,
  '0017_agent': agent,
  '0018_withdrawn_approvals': withdrawnApprovals,
  '0019_agent_approvals': agentApprovals,
  '0020_agent_allowances': agentAllowances,
  '0021_heard_voices': heardVoices,
  '0022_final_cuts': finalCuts,
  '0023_exports': exports,
  '0024_minimax': minimax,
  '0025_revised_prompt': revisedPrompt,
  '0026_drop_bedrock_images': dropBedrockImages,
  '0027_self_hosted_h3': selfHostedH3,
  '0028_self_hosted_h3_image': selfHostedH3Image,
  '0029_picked_sheet': pickedSheet,
  '0030_line_pauses': linePauses,
  '0031_previz': previz,
  '0032_archived_works': archivedWorks,
  '0033_line_delivery': lineDelivery,
  '0034_shot_english': shotEnglish,
  '0035_location_sound': locationSound,
  '0036_character_voices': characterVoices,
  '0037_speaking': speaking,
  '0038_stages': stages,
  '0039_openings': openings,
  '0040_first_frame': firstFrame,
  '0041_animated_3d': animated3d,
  '0042_own_machine': ownMachine,
  '0043_imported_videos': importedVideos,
  '0044_music': music,
  '0045_song_cuts': songCuts,
};

/**
 * 执行还没执行过的迁移，返回它们的名字。可以重复执行，也可以同时执行：
 * Kysely 用数据库锁保证同一时间只有一个在跑，并把全部迁移放在一次事务里。
 */
export const migrateToLatest = (db: Kysely<Database>) => migrate(db, migrations);

/**
 * 只执行这几条，做出和另一个数据库一样的结构。从旧的数据库搬内容过来时用：先做一个一样的，搬完再升级。有不
 * 认识的就报错。
 */
export async function migrateExactly(db: Kysely<Database>, names: string[]): Promise<void> {
  const wanted = Object.entries(migrations).filter(([name]) => names.includes(name));
  if (wanted.length !== names.length) throw new Error('有不认识的迁移');
  await migrate(db, Object.fromEntries(wanted));
}

async function migrate(db: Kysely<Database>, chosen: Record<string, Migration>) {
  const migrator = new Migrator({
    db,
    provider: { getMigrations: async () => mapValues(chosen, throughGuard) },
    // 编号小的后合并时，已经执行过后面几条的数据库也要能升级。
    allowUnorderedMigrations: true,
  });
  const { error, results } = await migrator.migrateToLatest();
  if (error) throw error;
  return (results ?? []).map((result) => result.migrationName);
}

/**
 * 升级时要改全部作品的内容，归档的也一样，所以先写明是在升级，guard_work 就不拦。只在升级的那个事务里有效。
 */
const throughGuard = ({ up }: Migration): Migration => ({
  up: async (db) => {
    await sql`select set_config('studio.migrating', 'on', true)`.execute(db);
    await up(db);
  },
});
const mapValues = <T, R>(record: Record<string, T>, change: (value: T) => R): Record<string, R> =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, change(value)]));

/** 数据库里执行过、这份程序却不认识的迁移：数据库被更新的程序升级过。空的数据库返回空数组。 */
export async function findUnknownMigrations(db: Kysely<Database>): Promise<string[]> {
  return unknownAmong(await readAppliedMigrations(db));
}

/** 这几条里，这份程序不认识的。备份里只记了名字，还没有数据库可以问。 */
export const unknownAmong = (names: string[]): string[] =>
  names.filter((name) => !(name in migrations));

/** 这个数据库执行过哪些迁移，按执行的先后。 */
export async function readAppliedMigrations(db: Kysely<Database>): Promise<string[]> {
  const { rows } = await sql<{ present: boolean }>`
    select to_regclass(${DEFAULT_MIGRATION_TABLE}) is not null as present`.execute(db);
  if (!rows[0]?.present) return [];
  const applied = await sql<{ name: string }>`
    select name from ${sql.table(DEFAULT_MIGRATION_TABLE)} order by timestamp, name`.execute(db);
  return applied.rows.map(({ name }) => name);
}
