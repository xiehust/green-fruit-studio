import type {
  AspectRatio,
  CameraMove,
  ImageContentType,
  ImagePurpose,
  Role,
  ShotSize,
  StyleType,
} from '@green-fruit/shared';
import type { ColumnType, Generated, JSONColumnType } from 'kysely';

type CreatedAt = ColumnType<Date, never, never>;
/** 写入后不能改的列。 */
type Fixed<T> = ColumnType<T, T, never>;
type FixedNullable<T> = ColumnType<T | null, T | null | undefined, never>;

export interface UsersTable {
  id: Generated<string>;
  username: string;
  password_hash: string;
  role: Role;
  disabled_at: ColumnType<Date | null, never, Date>;
  created_at: CreatedAt;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  data: JSONColumnType<Record<string, unknown>>;
  expires_at: Date;
}

/** 由 rate-limiter-flexible 读写，列名和顺序由它决定。 */
export interface SignInAttemptsTable {
  key: string;
  points: number;
  expire: string | null;
}

export interface WorksTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  name: string;
  aspect_ratio: Fixed<AspectRatio>;
  style_type: StyleType;
  style_description: string;
  budget_limit_cents: number | null;
  /** 最近一次分给镜头的编号。 */
  last_shot_number: Generated<number>;
  version: Generated<number>;
  /** 产生当前版本的那次保存的编号，每次修改 version 时一起更新。 */
  save_id: string;
  created_at: CreatedAt;
  updated_at: ColumnType<Date, never, Date>;
}

export interface CharactersTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  name: string;
  aliases: ColumnType<string[], string[] | undefined, string[]>;
  appearance: string;
  voice_id: string | null;
  disabled_at: ColumnType<Date | null, never, Date | null>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
}

/** 每个角色的称呼和全部别名。由触发器维护，只读取，不写入。 */
export interface CharacterNamesTable {
  work_id: ColumnType<string, never, never>;
  character_id: ColumnType<string, never, never>;
  name: ColumnType<string, never, never>;
}

export interface LocationsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  name: string;
  description: string;
  disabled_at: ColumnType<Date | null, never, Date | null>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
}

export interface LooksTable extends LocationsTable {
  character_id: Fixed<string>;
}

export interface MediaFilesTable {
  /** 也是文件的存储名，由接口服务生成。 */
  id: Fixed<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  content_type: Fixed<ImageContentType>;
  byte_size: Fixed<number>;
  width: Fixed<number>;
  height: Fixed<number>;
  created_at: CreatedAt;
}

export interface ReferenceImagesTable {
  media_id: Fixed<string>;
  work_id: Fixed<string>;
  look_id: FixedNullable<string>;
  location_id: FixedNullable<string>;
  purpose: Fixed<ImagePurpose>;
}

/** 数据库触发器拒绝修改和删除。 */
export interface ApprovedReferencesTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  look_id: FixedNullable<string>;
  location_id: FixedNullable<string>;
  number: Fixed<number>;
  name: Fixed<string>;
  description: Fixed<string>;
  character_name: FixedNullable<string>;
  character_appearance: FixedNullable<string>;
  approved_by: Fixed<string>;
  created_at: CreatedAt;
}

export interface ApprovedReferenceImagesTable {
  approved_id: Fixed<string>;
  media_id: Fixed<string>;
  work_id: Fixed<string>;
  purpose: Fixed<ImagePurpose>;
}

export interface EpisodesTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  /** 从小到大排列，中间可以有空号。 */
  position: number;
  title: string;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
}

export interface ScenesTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  episode_id: Fixed<string>;
  location_id: string;
  position: number;
  time: string;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
}

export interface SegmentsTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  scene_id: Fixed<string>;
  blocking: Generated<string>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
}

export interface ShotsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  scene_id: Fixed<string>;
  segment_id: string;
  number: Fixed<number>;
  position: number;
  duration_ms: number;
  size: ShotSize | null;
  camera_move: CameraMove | null;
  action: Generated<string>;
  camera_position: Generated<string>;
  lens: Generated<string>;
  composition: Generated<string>;
  eyeline: Generated<string>;
  focus: Generated<string>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
}

export interface ShotCastTable {
  shot_id: Fixed<string>;
  work_id: Fixed<string>;
  character_id: Fixed<string>;
  look_id: Fixed<string>;
  position: Fixed<number>;
}

export interface LinesTable {
  /** 由界面生成。 */
  id: Fixed<string>;
  work_id: Fixed<string>;
  shot_id: Fixed<string>;
  character_id: string;
  position: number;
  text: string;
  tone: string;
  offscreen: boolean;
  created_at: CreatedAt;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  sign_in_attempts: SignInAttemptsTable;
  works: WorksTable;
  characters: CharactersTable;
  character_names: CharacterNamesTable;
  looks: LooksTable;
  locations: LocationsTable;
  media_files: MediaFilesTable;
  reference_images: ReferenceImagesTable;
  approved_references: ApprovedReferencesTable;
  approved_reference_images: ApprovedReferenceImagesTable;
  episodes: EpisodesTable;
  scenes: ScenesTable;
  segments: SegmentsTable;
  shots: ShotsTable;
  shot_cast: ShotCastTable;
  lines: LinesTable;
}
