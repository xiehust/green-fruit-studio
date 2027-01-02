import type {
  ActivityChange,
  AgentApprovalStatus,
  AgentTarget,
  ApprovalDetails,
  ApprovalItem,
  ApprovalKind,
  AspectRatio,
  AuthMethod,
  BreakdownContent,
  CameraMove,
  ConfirmReason,
  ConnectionTest,
  CostState,
  ExportPlan,
  ExportStatus,
  FinalSettings,
  FormatLevel,
  FormerParagraph,
  HeardLine,
  ImagePurpose,
  ImageTarget,
  JobKind,
  JobStatus,
  LineDelivery,
  MediaContentType,
  PictureTarget,
  PlateSide,
  PrevizBeat,
  PrevizPerson,
  PrevizShot,
  Protocol,
  Purpose,
  RescriptSummary,
  RevoicedLine,
  Role,
  Scenario,
  ScriptFormat,
  SheetChoice,
  ShotEnglish,
  ShotSize,
  SongTiming,
  SourceLine,
  Speaking,
  SpeechCheck,
  Stall,
  StyleType,
  VideoMode,
  VoiceDelivery,
  WorkKind,
} from '@green-fruit/shared';
import type { ColumnType, Generated, JSONColumnType } from 'kysely';

type CreatedAt = ColumnType<Date, never, never>;
/** 由数据库的触发器写，程序不用管。 */
type UpdatedAt = ColumnType<Date, never, Date>;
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
  /** 漫剧还是 MV，建好之后不能改，见 ADR 0039。 */
  work_kind: ColumnType<WorkKind, WorkKind | undefined, never>;
  aspect_ratio: Fixed<AspectRatio>;
  style_type: StyleType;
  style_description: string;
  budget_limit_cents: number | null;
  /** 默认的视频模型，见 @green-fruit/models 的 VIDEO_MODELS。 */
  video_model: Generated<string>;
  /** 默认的生成方式。 */
  video_mode: Generated<VideoMode>;
  /** 有台词的镜头平常怎么拍，见 ADR 0032。 */
  speaking: Generated<Speaking>;
  /** 从什么时候起，新拍好的视频自动补现场声。关着的为 null。 */
  fills_sound_since: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** 最近一次分给镜头的编号。 */
  last_shot_number: Generated<number>;
  version: Generated<number>;
  /** 产生当前版本的那次保存的编号，每次修改 version 时一起更新。 */
  save_id: string;
  created_at: CreatedAt;
  updated_at: ColumnType<Date, never, Date>;
  /** 什么时候归档的。归档之后内容不能改，由数据库拦住，见迁移 0032。没有归档的为 null。 */
  archived_at: ColumnType<Date | null, never, Date | null>;
  /** 什么时候删掉的。只剩这一行和 deleted_costs，别的内容都没有了。 */
  deleted_at: ColumnType<Date | null, never, Date>;
}

/** 已经删掉的作品花过的每一笔，没有内容。 */
export interface DeletedCostsTable {
  job_id: Fixed<string>;
  work_id: Fixed<string>;
  kind: Fixed<JobKind>;
  model: Fixed<string>;
  simulated: Fixed<boolean>;
  cents: Fixed<number>;
  /** 花了钱、但模型没有填单价，算不出多少。 */
  unpriced: Fixed<boolean>;
  created_at: Fixed<Date>;
}

/** 记录已经删掉、文件还没有删完的。 */
export interface FilesToRemoveTable {
  media_id: Fixed<string>;
  created_at: CreatedAt;
}

export interface CharactersTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  name: string;
  aliases: ColumnType<string[], string[] | undefined, string[]>;
  appearance: string;
  voice_id: string | null;
  /** 平常怎么念。只有设过的几项。 */
  delivery: JSONColumnType<Partial<VoiceDelivery>, string | undefined, string>;
  disabled_at: ColumnType<Date | null, never, Date | null>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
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
  /** 这个地点听得到什么，用英文写，做环境声时用。没有写时是空的。 */
  sound: Generated<string>;
  disabled_at: ColumnType<Date | null, never, Date | null>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface LooksTable extends Omit<LocationsTable, 'sound'> {
  character_id: Fixed<string>;
  /** 主人选的底图。没有选过、或者改回自动的为空。 */
  picked_sheet: ColumnType<SheetChoice | null, never, string | null>;
}

export interface MediaFilesTable {
  /** 也是文件的存储名，由接口服务生成。 */
  id: Fixed<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  /** zip 是导出的素材包，x-previz 是白模算好的每一帧。 */
  content_type: Fixed<MediaContentType | 'application/zip' | 'application/x-previz'>;
  byte_size: Fixed<number>;
  /** 图片和视频才有。 */
  width: FixedNullable<number>;
  height: FixedNullable<number>;
  /** 音频和视频才有。 */
  duration_ms: FixedNullable<number>;
  /** 由哪个文件处理得到，做了什么处理。 */
  derived_from: FixedNullable<string>;
  derived_as: FixedNullable<string>;
  created_at: CreatedAt;
}

export interface ReferenceImagesTable {
  media_id: Fixed<string>;
  work_id: Fixed<string>;
  look_id: FixedNullable<string>;
  location_id: FixedNullable<string>;
  purpose: Fixed<ImagePurpose>;
  /** 放上去的时间。换回以前出的图时，比图片本身晚。 */
  placed_at: CreatedAt;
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
  /** 现在用的是哪份剧本的哪一集。自己建的集没有。 */
  script_episode_id: ColumnType<string | null, string | null | undefined, string | null>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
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
  updated_at: UpdatedAt;
}

export interface SegmentsTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  scene_id: string;
  blocking: Generated<string>;
  /** 单独选的视频模型。null 表示用作品的默认模型。 */
  video_model: string | null;
  /** 单独选的拍法。null 表示照作品的。 */
  speaking: ColumnType<Speaking | null, Speaking | null | undefined, Speaking | null>;
  /** 合成一段或拆开之后，不再用的段原来的镜头，按先后。正在用的为 null。 */
  retired_shots: ColumnType<string[] | null, string[] | null | undefined>;
  /** video_model 是合成一段时由程序定的，不是人选的。 */
  model_from_merge: Generated<boolean>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/** 白模的一版。写好之后，只有用不用它、挂在哪一段和视频会变。 */
export interface PrevizesTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  /** 段删掉之后为 null。 */
  segment_id: string | null;
  number: Fixed<number>;
  in_use: Generated<boolean>;
  /** 主人看过，不清掉。 */
  seen: Generated<boolean>;
  code: Fixed<string>;
  shots: ColumnType<PrevizShot[], string, never>;
  people: ColumnType<PrevizPerson[], string, never>;
  beats: ColumnType<PrevizBeat[], string, never>;
  track_id: Fixed<string>;
  video_id: string | null;
  attempts: Generated<number>;
  problem: Generated<string>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

/** 一场戏的舞台。没有摆过的没有这一行。 */
export interface StagesTable {
  scene_id: Fixed<string>;
  work_id: Fixed<string>;
  content: JSONColumnType<object>;
  /** 上一次给各段写的开场站位，按段的编号。 */
  blockings: JSONColumnType<Record<string, string>>;
  version: number;
  /** 和 scene_id 一样时，算没有摆过。 */
  save_id: string;
  updated_at: Generated<Date>;
}

/** 空景和开场图选的是哪一张，最后一条算数，见 ADR 0034。空景有 scene_id 和 side，开场图有 shot_id。 */
export interface PictureChoicesTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  scene_id: FixedNullable<string>;
  side: FixedNullable<PlateSide>;
  shot_id: FixedNullable<string>;
  /** 为空表示不用了。 */
  job_id: Fixed<string | null>;
  /** 选的时候是什么样：开场图是 OpeningSnapshot，空景是 ImageInput 的 plate。 */
  basis: ColumnType<object | null, string | null, never>;
  chosen_by: Fixed<string>;
  created_at: CreatedAt;
}

export interface ShotsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  scene_id: string;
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
  /** 给模型看的英文。没有写时为 null。 */
  english: ColumnType<ShotEnglish | null, string | null | undefined, string | null>;
  /** 选好开场图的，从它开始拍。 */
  from_opening: Generated<boolean>;
  /** 一起带不带空景。null 是照景别自动。 */
  opening_plate: ColumnType<boolean | null, boolean | null | undefined, boolean | null>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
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
  /** 说之前停多久。 */
  pause_ms: Generated<number>;
  /** 怎么念。只有设过的几项。 */
  delivery: JSONColumnType<Partial<LineDelivery>, string | undefined, string>;
  created_at: CreatedAt;
}

export interface JobsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  /** 同一次提交里的哪一项：配音是台词的编号，视频是空字符串。 */
  request_item: Fixed<string>;
  work_id: Fixed<string>;
  kind: Fixed<JobKind>;
  model: Fixed<string>;
  model_label: Fixed<string>;
  simulated: Fixed<boolean>;
  segment_id: FixedNullable<string>;
  shot_id: FixedNullable<string>;
  line_id: FixedNullable<string>;
  /** 拆分剧本的任务不属于任何镜头，为空。 */
  shot_number: Fixed<number | null>;
  /** 拆分的是哪一集剧本。 */
  script_episode_id: FixedNullable<string>;
  /** 现场声是给哪个视频任务做的。环境声和别的任务为空。 */
  source_job_id: FixedNullable<string>;
  /** 照谁的标准音重说，见 ADR 0031。现场声和别的都没有。 */
  speaker_id: FixedNullable<string>;
  /** 对歌词、分人声的是哪一段音乐，它被删除后为空。别的任务没有。 */
  music_id: FixedNullable<string>;
  /** 图片和图片提示词是为哪个造型或地点做的，正好一个；它被删除后为空。环境声也写在 location_id。 */
  look_id: FixedNullable<string>;
  location_id: FixedNullable<string>;
  /** 画的是什么。只有图片才有。 */
  image_target: FixedNullable<ImageTarget | PictureTarget>;
  /** 空景是给哪一场出的，开场图是给哪个镜头出的，见 ADR 0034。它被删除后为空。 */
  scene_id: FixedNullable<string>;
  opening_shot_id: FixedNullable<string>;
  /** 用了主人设置的哪个文字模型。模拟的为空。 */
  text_model_id: FixedNullable<string>;
  /** 供应商给的用量，几次请求加在一起，只有文字模型才有。算花费要用 job_answers 里每一次的。 */
  usage: ColumnType<unknown, string | null | undefined, string | null>;
  /** 已经收到多少字，用来显示进度。 */
  received_chars: Generated<number>;
  /** 提交时的完整快照，类型见 @green-fruit/models 的 VideoInput、SpeechInput、BreakdownInput、ImageInput 和 ImagePromptInput。 */
  input: JSONColumnType<object, string, never>;
  /** 图片要等这个任务把提示词整理好才能开始。没有整理成，图片也跟着结束，不花钱。 */
  prompt_job_id: FixedNullable<string>;
  /** 等提示词的图片，整理好之后实际要用的内容，类型是 ImageInput。只写一次；不用等的一直为空，用 input。 */
  final_input: ColumnType<object | null, never, string>;
  /** 图片模型自己改写之后、实际用的提示词。不改写的为空。 */
  revised_prompt: string | null;
  /** input.snapshot 的哈希，用 snapshotHash 算。只有视频才有，以前的任务也没有。 */
  snapshot_hash: FixedNullable<string>;
  estimated_cents: Fixed<number>;
  cost_cents: number;
  cost_state: CostState;
  status: JobStatus;
  problem: Generated<string>;
  provider_job_id: string | null;
  provider_status: 'queued' | 'running' | 'paused' | null;
  cancel_requested_at: Date | null;
  attempts: Generated<number>;
  next_attempt_at: ColumnType<Date, Date | undefined, Date>;
  created_by: Fixed<string>;
  created_at: CreatedAt;
  /** 真实任务用的是哪个供应商。模拟的为 null。 */
  provider_id: FixedNullable<string>;
  /** 视频的生成方式。配音为 null。 */
  video_mode: FixedNullable<VideoMode>;
  expires_at: Date | null;
  overdue_at: Date | null;
  /** 自己部署的机器为什么查不到进展，从什么时候开始。查到一次就清空。 */
  stall: Stall | null;
  stalled_since: Date | null;
  /** 机器连续几次说没有这个任务。 */
  missing_times: Generated<number>;
  stopped_at: Date | null;
  claimed: Generated<boolean>;
  resubmit_until: Date | null;
  /** 供应商太忙拒绝过几次，每一次都可能扣了费。 */
  busy_refusals: Generated<number>;
  /** 从什么时候起一直交不上去。 */
  refused_since: Date | null;
  vendor_account: string | null;
  /** 余额不足时停下来的时间。 */
  paused_at: Date | null;
  /** 停下之后变了什么，要人确认才能交。不用确认的为 null。 */
  confirm_reasons: ColumnType<ConfirmReason[] | null, string[] | null | undefined, string[] | null>;
  /** 人确认时，现在的内容是什么样。 */
  confirmed_key: string | null;
  /** agent 的哪一步提交的。主人自己提交的为 null。 */
  agent_activity_id: FixedNullable<string>;
  /** 主人在哪一份里批准的。真实的任务由 agent 提出时才有。 */
  approval_id: FixedNullable<string>;
}

export interface JobEventsTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  job_id: Fixed<string>;
  status: Fixed<JobStatus>;
  message: Fixed<string>;
  user_id: FixedNullable<string>;
  created_at: CreatedAt;
}

export interface JobFilesTable {
  work_id: Fixed<string>;
  job_id: Fixed<string>;
  role: Fixed<'material' | 'result'>;
  position: Fixed<number>;
  media_id: Fixed<string>;
}

/** 真的生成的视频里，每句台词实际几时说。每个视频一行，由后台比出来，随时能重新算。 */
export interface HeardVoicesTable {
  job_id: Fixed<string>;
  work_id: Fixed<string>;
  /** 用哪一版算法比的。算法改了，旧的会重新比。 */
  version: number;
  /** 从视频里单独取出来的声音。视频没有声音时为 null。 */
  sound_id: string | null;
  lines: JSONColumnType<HeardLine[]>;
  /** 这几句录音之外，还有多久差不多一样响的声音。 */
  extra_ms: number;
  /** 没有台词的视频里，像是有人说话的有多久。有台词的，或者还没有听过时为 null。 */
  talk_ms: number | null;
  /** 从头到尾都没有声音。 */
  is_silent: Generated<boolean>;
  /** 没有比成的原因，例如文件找不到了。比成时为空。 */
  problem: string;
  /** 照标准音重说的才有：听写和相似度。没有核对的为 null。 */
  speech: JSONColumnType<SpeechCheck | null, string | null | undefined, string | null>;
  created_at: CreatedAt;
}

/** 角色的标准音。每个角色最近定稿的那一段是现在用的。 */
export interface ReferenceVoicesTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  character_id: Fixed<string>;
  media_id: Fixed<string>;
  source: JSONColumnType<StoredVoiceSource, string, never>;
  created_by: Fixed<string>;
  created_at: CreatedAt;
  approved_by: string | null;
  approved_at: Date | null;
}
/** 做的时候用的是哪个音色、哪几句。 */
export type StoredVoiceSource =
  { kind: 'sample'; voiceId: string } | { kind: 'takes'; jobIds: string[] };

/** 一个视频照标准音重说之后，几个人的接成的一条声音。 */
export interface RevoicingsTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  source_job_id: Fixed<string>;
  take_ids: Fixed<string[]>;
  /** 时间换了，换人的地方也要跟着变，会重新接一条。 */
  media_id: string;
  /** 后来才有听写的模型时，时间会换成听出来的。 */
  lines: JSONColumnType<RevoicedLine[], string, string>;
  created_at: CreatedAt;
}

/** 作品的音乐：主人上传的，和在 studio 里出了之后选用的。 */
export interface MusicsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  name: Fixed<string>;
  /** 在 studio 里出的，和任务的结果是同一个文件。 */
  media_id: Fixed<string>;
  created_by: Fixed<string>;
  created_at: CreatedAt;
  /** 是哪个任务出的。上传的为空。 */
  job_id: FixedNullable<string>;
}

/** 一首歌每句几时唱，分出来的人声和伴奏，见 ADR 0040。跟着声音文件走，候选和选用之后是同一份。 */
export interface SongDetailsTable {
  media_id: Fixed<string>;
  work_id: Fixed<string>;
  lyrics: string;
  timing: ColumnType<SongTiming | null, string | null, string | null>;
  /** 没有对成的原因。 */
  problem: Generated<string>;
  /** 歌本身要告诉主人的，例如没有唱完。 */
  notes: Generated<string>;
  vocals_id: string | null;
  accompaniment_id: string | null;
  updated_at: ColumnType<Date, Date | undefined, Date>;
}

/** 一集的成片设置。没有改过的集没有这一行。 */
export interface FinalCutsTable {
  episode_id: Fixed<string>;
  work_id: Fixed<string>;
  settings: JSONColumnType<Partial<FinalSettings>>;
  /** 数据库从 settings 里算出来的。 */
  music_id: ColumnType<string | null, never, never>;
  version: number;
  save_id: string;
  updated_at: Generated<Date>;
}

/** 一支 MV 照歌切的版本，见 ADR 0039。还没有切过的没有这一行，版本算 1。 */
export interface SongCutsTable {
  episode_id: Fixed<string>;
  work_id: Fixed<string>;
  version: number;
  save_id: string;
  /** 这一次写之前的那一版。 */
  before: unknown;
  /** 换歌之前的切点。之后又挪过的为 null。 */
  carried: unknown;
  updated_at: Generated<Date>;
}
/** 照歌切时去掉的镜头，原样留着，撤销时放回来。 */
export interface SongCutRemovedTable {
  shot_id: Fixed<string>;
  work_id: Fixed<string>;
  episode_id: Fixed<string>;
  rows: unknown;
  removed_at: Generated<Date>;
}

/** 一个镜头从歌里的第几毫秒到第几毫秒，谁在唱。总是整支一起写，所以首尾相接。 */
export interface SongSpansTable {
  shot_id: Fixed<string>;
  work_id: Fixed<string>;
  episode_id: Fixed<string>;
  start_ms: number;
  end_ms: number;
  singer_id: string | null;
  /** 选他在唱时自动加进画面的造型。主人自己加的为 null。 */
  added_look_id: string | null;
}

/** 导出过的成片，和正在做的。 */
export interface ExportsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  episode_id: Fixed<string>;
  /** pack 是素材包。 */
  kind: Fixed<'video' | 'pack'>;
  plan: ColumnType<ExportPlan, string, never>;
  status: Generated<ExportStatus>;
  progress: Generated<number>;
  remaining_ms: number | null;
  /** 开始过几次还没有进展。 */
  attempts: Generated<number>;
  cancel_requested_at: Date | null;
  problem: Generated<string>;
  media_id: string | null;
  created_by: Fixed<string>;
  created_at: CreatedAt;
  finished_at: Date | null;
}

/** 还没有做完的导出要用的文件。 */
export interface ExportFilesTable {
  export_id: Fixed<string>;
  work_id: Fixed<string>;
  media_id: Fixed<string>;
}

/** 撤回的定稿，只增不改。 */
export interface WithdrawnApprovalsTable {
  approved_id: Fixed<string>;
  work_id: Fixed<string>;
  withdrawn_by: Fixed<string>;
  created_at: CreatedAt;
}

/** 外面的 agent 连上来一次。 */
export interface AgentSessionsTable {
  id: Generated<string>;
  /** 它自己报的名字，只用来显示。 */
  client: Fixed<string>;
  client_version: Fixed<string>;
  connected_at: CreatedAt;
  ended_at: Date | null;
}

/** agent 做的一步。和这一步写的内容在同一个事务里写入。 */
export interface AgentActivitiesTable {
  id: Fixed<string>;
  session_id: Fixed<string>;
  work_id: string | null;
  episode_id: string | null;
  tool: Fixed<string>;
  status: 'done' | 'failed' | 'refused';
  summary: string;
  quote: Fixed<string>;
  target: ColumnType<AgentTarget | null, string | null | undefined, string | null>;
  changes: JSONColumnType<ActivityChange[], string | undefined, string>;
  /** 类型是 apps/api 的 UndoStep[]。 */
  undo: ColumnType<unknown, string | null | undefined, string | null>;
  undo_expired: Generated<boolean>;
  undone_at: Date | null;
  undone_by: string | null;
  answer: string;
  created_at: CreatedAt;
}

/** agent 提的、要主人批准的一份。提出来之后内容不能改，决定了也不能反悔。 */
export interface AgentApprovalsTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  activity_id: Fixed<string>;
  kind: Fixed<ApprovalKind>;
  /** 类型是 apps/api 的 ApprovedRequest[]。 */
  requests: ColumnType<unknown, string, never>;
  targets: Fixed<string[]>;
  items: ColumnType<ApprovalItem[], string, never>;
  details: ColumnType<(ApprovalDetails | null)[], string, never>;
  cents: Fixed<number>;
  fingerprint: Fixed<string>;
  status: Generated<AgentApprovalStatus>;
  reason: Generated<string>;
  /** 恢复备份时作废的，之后可能已经批准过、花过钱。 */
  maybe_done: Generated<boolean>;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: CreatedAt;
  expires_at: ColumnType<Date, never, never>;
  /** 从哪一笔额度里花的。主人自己点的批准为 null。 */
  allowance_id: string | null;
}

/** 主人给一部作品的额度。同时只有一笔能用。 */
export interface AgentAllowancesTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  limit_cents: number;
  expires_at: Date | null;
  granted_by: string;
  granted_at: CreatedAt;
  ended_at: Date | null;
}

/** 只有一行：主人有没有让 agent 停下。 */
export interface AgentControlTable {
  only_row: Generated<boolean>;
  stopped_at: Date | null;
  stopped_by: string | null;
}

/** 只增不改，最新的一条就是现在的选用。 */
export interface SelectionsTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  segment_id: FixedNullable<string>;
  line_id: FixedNullable<string>;
  /** 为空表示取消选用。 */
  job_id: Fixed<string | null>;
  selected_by: Fixed<string>;
  created_at: CreatedAt;
}

export interface AcceptedChangesTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  job_id: Fixed<string>;
  fingerprint: Fixed<string>;
  changes: ColumnType<unknown, string, never>;
  accepted_by: Fixed<string>;
  created_at: CreatedAt;
}

/** 首页收起的提醒，任务和拆分稿正好有一个。 */
export interface DismissedRemindersTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  job_id: FixedNullable<string>;
  breakdown_id: FixedNullable<string>;
  dismissed_by: Fixed<string>;
  created_at: CreatedAt;
}

/** 已经收到、还没有保存好的结果。content 是原始内容，media_id 是没有通过检查的文件，至少有一个。 */
export interface ReceivedResultsTable {
  job_id: Fixed<string>;
  work_id: Fixed<string>;
  content: Buffer | null;
  expected_ms: number | null;
  media_id: string | null;
  info: ColumnType<unknown, string | null, string | null>;
  problem: Generated<string>;
  created_at: CreatedAt;
}

/** 导入的剧本。原文写入后不能改。 */
export interface ScriptsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  name: Fixed<string>;
  format: Fixed<ScriptFormat>;
  /** 完整的原文。 */
  content: Fixed<string>;
  /** 文件里没有导入的内容，例如图片和脚注。 */
  notes: Fixed<string[]>;
  created_by: Fixed<string>;
  created_at: CreatedAt;
}

/** 剧本里的一集，按段落保存。第 n 段是 paragraphs 的第 n 个。 */
export interface ScriptEpisodesTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  script_id: Fixed<string>;
  position: Fixed<number>;
  title: Fixed<string>;
  paragraphs: JSONColumnType<string[], string, never>;
}

/** 模型的每一次回答，原样留着。只增不改。 */
export interface JobAnswersTable {
  job_id: Fixed<string>;
  work_id: Fixed<string>;
  /** 第几次请求，从 1 开始。 */
  number: Fixed<number>;
  raw: Fixed<string>;
  /** 解析出来的 JSON 的文字。不是合法 JSON 时为空。 */
  value: Fixed<string | null>;
  /** 核对后发现的问题。 */
  problems: ColumnType<string[], string, never>;
  /** 不能再问的原因：没有正常写完，或者程序核对不了。只是不合格时为空。 */
  failure: FixedNullable<string>;
  /** 供应商给的这一次的用量，没有给就为空。 */
  usage: ColumnType<unknown, string | null, never>;
  created_at: CreatedAt;
}

/** 拆分稿。内容在 breakdown_versions 里，version 是当前版本。 */
export interface BreakdownsTable {
  id: Generated<string>;
  work_id: Fixed<string>;
  script_episode_id: Fixed<string>;
  job_id: Fixed<string>;
  /** 模型没有做好的地方。 */
  problems: ColumnType<string[], string, never>;
  version: Generated<number>;
  save_id: string;
  /** 确认之后建好的集。集被删除后变成空。 */
  episode_id: string | null;
  confirm_request_id: string | null;
  confirmed_by: string | null;
  confirmed_at: ColumnType<Date | null, never, Date>;
  created_at: CreatedAt;
}

/** 拆分稿的每一版。只增不改，所以能退回到任何一版。 */
export interface BreakdownVersionsTable {
  breakdown_id: Fixed<string>;
  work_id: Fixed<string>;
  version: Fixed<number>;
  save_id: Fixed<string>;
  /** 这一版做了什么。 */
  label: Fixed<string>;
  content: JSONColumnType<BreakdownContent, string, never>;
  created_by: Fixed<string>;
  created_at: CreatedAt;
}

/**
 * 镜头和台词对应这一集现在那份剧本（episodes.script_episode_id）的哪几段，换剧本时用来对照。
 * 不能改，换剧本之后整条换成新的。
 */
export interface ShotSourcesTable {
  shot_id: Fixed<string>;
  work_id: Fixed<string>;
  /** 出自哪份拆分稿。换剧本时新加的镜头没有。 */
  breakdown_id: FixedNullable<string>;
  paragraphs: Fixed<number[]>;
  lines: JSONColumnType<SourceLine[], string, never>;
  /** 从剧本来的动作，用来看出主人有没有改过。拆分稿里就改写过的为 null。 */
  action: FixedNullable<string>;
  /** 换剧本时选了“保持原样”，镜头还照着的旧原文。 */
  former: ColumnType<FormerParagraph[], string | undefined, never>;
}

/** 每一次换剧本。只有撤销会改它：撤销后一次时，前一次的 after_hash 也跟着变。 */
export interface RescriptsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  work_id: Fixed<string>;
  episode_id: Fixed<string>;
  from_script_episode_id: Fixed<string>;
  to_script_episode_id: Fixed<string>;
  /** 改了什么，给人看的。 */
  summary: JSONColumnType<RescriptSummary, string, never>;
  /** 到这一次为止，用过的剧本里没有做成镜头的段落。 */
  omitted: Fixed<string[]>;
  /** 改之前的全部内容，撤销时照着恢复。 */
  before: ColumnType<unknown, string, never>;
  /** 刚改好时的哈希。对不上说明之后又改过，不能撤销。 */
  after_hash: string;
  created_by: Fixed<string>;
  created_at: CreatedAt;
  undone_by: string | null;
  undone_at: ColumnType<Date | null, never, Date>;
}

/** 只拆了新加的几段，不是完整的一集，所以不放进 breakdowns。 */
export interface PartialBreakdownsTable {
  job_id: Fixed<string>;
  work_id: Fixed<string>;
  script_episode_id: Fixed<string>;
  /** 拆了哪几段。content 里的第 n 段是 paragraphs 的第 n 个。 */
  paragraphs: Fixed<number[]>;
  content: JSONColumnType<BreakdownContent, string, never>;
  problems: ColumnType<string[], string, never>;
  created_at: CreatedAt;
}

/** 模拟供应商自己的记录。 */
export interface SimulatedRequestsTable {
  id: Fixed<string>;
  kind: Fixed<JobKind>;
  scenario: Fixed<Scenario>;
  payload: JSONColumnType<object, string, never>;
  queries: Generated<number>;
  downloads: Generated<number>;
  cancelled_at: ColumnType<Date | null, never, Date>;
  received_at: CreatedAt;
}

export interface ProvidersTable {
  id: Fixed<string>;
  request_id: Fixed<string>;
  name: string;
  protocol: Protocol;
  auth: AuthMethod;
  base_url: string | null;
  region: string | null;
  /** 加密后的密钥。只用 @green-fruit/models/text 的 sealKey 写，不直接读。 */
  key_ciphertext: Buffer | null;
  key_nonce: Buffer | null;
  key_master: string | null;
  key_last4: string | null;
  disabled_at: ColumnType<Date | null, never, Date | null>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
}

export interface TextModelsTable {
  id: Generated<string>;
  request_id: Fixed<string>;
  provider_id: Fixed<string>;
  name: string;
  sees_images: boolean;
  input_per_million_cents: number | null;
  output_per_million_cents: number | null;
  /** 和 last_test 一样由系统记录，不影响 version。 */
  format_level: ColumnType<FormatLevel | null, never, FormatLevel | null>;
  last_test: ColumnType<ConnectionTest | null, never, string | null>;
  disabled_at: ColumnType<Date | null, never, Date | null>;
  version: Generated<number>;
  save_id: string;
  created_at: CreatedAt;
}

/** 每个用途的默认模型。每个用途一行，由迁移建好。 */
export interface PurposeModelsTable {
  purpose: Fixed<Purpose>;
  model_id: string | null;
  /** 图片用途用哪个供应商的哪个图片模型，见 @green-fruit/models 的 IMAGE_MODELS。都为空时用模拟的。 */
  provider_id: string | null;
  image_model: string | null;
  version: Generated<number>;
  save_id: string;
}

/** 整个 studio 默认的视频模型和生成方式，只有一行，由迁移建好。 */
export interface VideoDefaultTable {
  video_model: string;
  video_mode: VideoMode;
  version: Generated<number>;
  save_id: string;
}

/** 已经上传给供应商的素材。只是缓存，供应商那边没有了就重新上传。 */
export interface VendorAssetsTable {
  provider_id: Fixed<string>;
  media_id: Fixed<string>;
  asset_id: string;
  created_at: CreatedAt;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  sign_in_attempts: SignInAttemptsTable;
  works: WorksTable;
  deleted_costs: DeletedCostsTable;
  files_to_remove: FilesToRemoveTable;
  characters: CharactersTable;
  character_names: CharacterNamesTable;
  looks: LooksTable;
  locations: LocationsTable;
  media_files: MediaFilesTable;
  reference_images: ReferenceImagesTable;
  approved_references: ApprovedReferencesTable;
  withdrawn_approvals: WithdrawnApprovalsTable;
  /** 没有撤回的定稿，只能读。 */
  standing_approvals: ApprovedReferencesTable;
  approved_reference_images: ApprovedReferenceImagesTable;
  episodes: EpisodesTable;
  scenes: ScenesTable;
  segments: SegmentsTable;
  previzes: PrevizesTable;
  stages: StagesTable;
  picture_choices: PictureChoicesTable;
  shots: ShotsTable;
  shot_cast: ShotCastTable;
  lines: LinesTable;
  jobs: JobsTable;
  job_events: JobEventsTable;
  job_files: JobFilesTable;
  heard_voices: HeardVoicesTable;
  reference_voices: ReferenceVoicesTable;
  revoicings: RevoicingsTable;
  musics: MusicsTable;
  song_details: SongDetailsTable;
  final_cuts: FinalCutsTable;
  song_cuts: SongCutsTable;
  song_spans: SongSpansTable;
  song_cut_removed: SongCutRemovedTable;
  exports: ExportsTable;
  export_files: ExportFilesTable;
  selections: SelectionsTable;
  accepted_changes: AcceptedChangesTable;
  dismissed_reminders: DismissedRemindersTable;
  received_results: ReceivedResultsTable;
  simulated_requests: SimulatedRequestsTable;
  scripts: ScriptsTable;
  script_episodes: ScriptEpisodesTable;
  job_answers: JobAnswersTable;
  breakdowns: BreakdownsTable;
  breakdown_versions: BreakdownVersionsTable;
  shot_sources: ShotSourcesTable;
  rescripts: RescriptsTable;
  partial_breakdowns: PartialBreakdownsTable;
  providers: ProvidersTable;
  text_models: TextModelsTable;
  purpose_models: PurposeModelsTable;
  video_default: VideoDefaultTable;
  vendor_assets: VendorAssetsTable;
  agent_sessions: AgentSessionsTable;
  agent_activities: AgentActivitiesTable;
  agent_allowances: AgentAllowancesTable;
  agent_approvals: AgentApprovalsTable;
  agent_control: AgentControlTable;
}
