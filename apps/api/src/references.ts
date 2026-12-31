import type { Database } from '@green-fruit/db';
import {
  type ApprovalStatus,
  type ApprovedReference,
  IMAGE_PURPOSES,
  type ImageContentType,
  type ImagePurpose,
  missingPurposes,
  type Reference,
  type ReferenceImage,
  type ReferenceKind,
  type ReferenceSummary,
  type ReferenceText,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { anyOf } from './any-of.ts';

export const TABLES = { look: 'looks', location: 'locations' } as const;
export const OWNER_COLUMNS = { look: 'look_id', location: 'location_id' } as const;

/** 读哪些造型或地点。ids 和 workIds 可以有很多个，一次读完。 */
type ReferenceFilter =
  { id: string } | { ids: string[] } | { workId: string } | { characterId: string };

/** 读取一部作品、一个角色或指定编号的造型或地点，按新建的先后排列。 */
export async function readReferences(
  db: Kysely<Database>,
  kind: ReferenceKind,
  filter: ReferenceFilter,
): Promise<Reference[]> {
  const rows = await (kind === 'look' ? selectLooks(db, filter) : selectLocations(db, filter));
  const owner = OWNER_COLUMNS[kind];
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];

  const images = await db
    .selectFrom('reference_images as image')
    .innerJoin('media_files as media', 'media.id', 'image.media_id')
    .select([`image.${owner} as owner_id`, 'image.purpose', ...MEDIA_COLUMNS])
    .$narrowType<ImageMedia>()
    .where(`image.${owner}`, '=', anyOf(ids))
    .orderBy('media.created_at')
    .execute();
  const approved = await db
    .selectFrom('standing_approvals as approved')
    .innerJoin('users', 'users.id', 'approved.approved_by')
    .selectAll('approved')
    .select('users.username')
    .where(`approved.${owner}`, '=', anyOf(ids))
    .orderBy('approved.number', 'desc')
    .execute();
  const approvedImages = await db
    .selectFrom('approved_reference_images as image')
    .innerJoin('standing_approvals as approved', 'approved.id', 'image.approved_id')
    .innerJoin('media_files as media', 'media.id', 'image.media_id')
    .select(['image.approved_id', 'image.purpose', ...MEDIA_COLUMNS])
    .$narrowType<ImageMedia>()
    .where(`approved.${owner}`, '=', anyOf(ids))
    .orderBy('media.created_at')
    .execute();

  const imagesOf = Map.groupBy(images, (image) => image.owner_id);
  const versionsOf = Map.groupBy(approved, (version) => version[owner]);
  const versionImages = Map.groupBy(approvedImages, (image) => image.approved_id);
  return rows.map((row) => {
    const draft = {
      name: row.name,
      description: row.description,
      characterName: row.character_name,
      characterAppearance: row.character_appearance,
      images: toImages(imagesOf.get(row.id) ?? []),
    };
    const history = (versionsOf.get(row.id) ?? []).map(
      (version): ApprovedReference => ({
        id: version.id,
        number: version.number,
        name: version.name,
        description: version.description,
        characterName: version.character_name,
        characterAppearance: version.character_appearance,
        images: toImages(versionImages.get(version.id) ?? []),
        approvedBy: version.username,
        approvedAt: version.created_at.toISOString(),
      }),
    );
    return {
      kind,
      id: row.id,
      work: { id: row.work_id, name: row.work_name },
      character: row.character_id
        ? {
            id: row.character_id,
            version: row.character_version as number,
            disabledAt: row.character_disabled_at?.toISOString() ?? null,
          }
        : null,
      ...draft,
      sound: row.sound ?? '',
      version: row.version,
      saveId: row.save_id,
      disabledAt: row.disabled_at?.toISOString() ?? null,
      status: statusOf(draft, history[0]),
      approved: history,
    };
  });
}

export const toSummary = (reference: Reference): ReferenceSummary => ({
  id: reference.id,
  name: reference.name,
  status: reference.status,
  disabledAt: reference.disabledAt,
  missing: missingPurposes(reference.kind, reference.images),
  imageId: coverOf(reference),
});

const COVER_PURPOSE: Record<ReferenceKind, ImagePurpose> = { look: 'face', location: 'wide' };

function coverOf({ kind, images }: Reference): string | null {
  const cover = images.find(({ purpose }) => purpose === COVER_PURPOSE[kind]) ?? images[0];
  return cover?.id ?? null;
}

type Content = ReferenceText & { images: ReferenceImage[] };

function statusOf(draft: Content, current: ApprovedReference | undefined): ApprovalStatus {
  if (!current) return 'none';
  return contentKey(draft) === contentKey(current) ? 'approved' : 'changed';
}

/** 两份内容相同时，结果也相同。换过的图片有新的编号，所以只比较编号和用途。 */
function contentKey(content: Content): string {
  return JSON.stringify([
    content.name,
    content.description,
    content.characterName,
    content.characterAppearance,
    content.images.map(({ purpose, id }) => `${purpose} ${id}`).sort(),
  ]);
}

const MEDIA_COLUMNS = [
  'media.id',
  'media.content_type',
  'media.byte_size',
  'media.width',
  'media.height',
] as const;

/** 参考图一定是图片，所以有画面尺寸。 */
interface ImageMedia {
  content_type: ImageContentType;
  width: number;
  height: number;
}

interface ImageRow extends ImageMedia {
  id: string;
  purpose: ImagePurpose;
  byte_size: number;
}

/** 按用途排列，同一用途里先上传的在前。 */
function toImages(rows: ImageRow[]): ReferenceImage[] {
  return rows
    .map((row) => ({
      id: row.id,
      purpose: row.purpose,
      contentType: row.content_type,
      byteSize: row.byte_size,
      width: row.width,
      height: row.height,
    }))
    .sort((a, b) => IMAGE_PURPOSES.indexOf(a.purpose) - IMAGE_PURPOSES.indexOf(b.purpose));
}

interface OwnerRow {
  id: string;
  work_id: string;
  work_name: string;
  name: string;
  description: string;
  /** 造型没有。 */
  sound: string | null;
  version: number;
  save_id: string;
  disabled_at: Date | null;
  character_id: string | null;
  character_name: string | null;
  character_appearance: string | null;
  character_version: number | null;
  character_disabled_at: Date | null;
}

const OWNER_FIELDS = [
  'id',
  'work_id',
  'name',
  'description',
  'version',
  'save_id',
  'disabled_at',
] as const;

function selectLooks(db: Kysely<Database>, filter: ReferenceFilter): Promise<OwnerRow[]> {
  const query = db
    .selectFrom('looks as item')
    .innerJoin('works', 'works.id', 'item.work_id')
    .innerJoin('characters as character', 'character.id', 'item.character_id')
    .select(OWNER_FIELDS.map((field) => `item.${field}` as const))
    .select((eb) => eb.val<string | null>(null).as('sound'))
    .select([
      'works.name as work_name',
      'character.id as character_id',
      'character.name as character_name',
      'character.appearance as character_appearance',
      'character.version as character_version',
      'character.disabled_at as character_disabled_at',
    ])
    .orderBy('item.id');
  if ('id' in filter) return query.where('item.id', '=', filter.id).execute();
  if ('ids' in filter) return query.where('item.id', '=', anyOf(filter.ids)).execute();
  if ('workId' in filter) return query.where('item.work_id', '=', filter.workId).execute();
  return query.where('item.character_id', '=', filter.characterId).execute();
}

function selectLocations(db: Kysely<Database>, filter: ReferenceFilter): Promise<OwnerRow[]> {
  if ('characterId' in filter) throw new Error('地点不属于角色');
  const query = db
    .selectFrom('locations as item')
    .innerJoin('works', 'works.id', 'item.work_id')
    .select(OWNER_FIELDS.map((field) => `item.${field}` as const))
    .select((eb) => [
      'works.name as work_name',
      'item.sound',
      eb.val<string | null>(null).as('character_id'),
      eb.val<string | null>(null).as('character_name'),
      eb.val<string | null>(null).as('character_appearance'),
      eb.val<number | null>(null).as('character_version'),
      eb.val<Date | null>(null).as('character_disabled_at'),
    ])
    .orderBy('item.id');
  if ('id' in filter) return query.where('item.id', '=', filter.id).execute();
  if ('ids' in filter) return query.where('item.id', '=', anyOf(filter.ids)).execute();
  return query.where('item.work_id', '=', filter.workId).execute();
}
