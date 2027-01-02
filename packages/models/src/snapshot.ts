import { hash } from 'node:crypto';
import type {
  AspectRatio,
  FilmedSpan,
  PrevizBeat,
  PrevizPerson,
  PrevizShot,
  ReferenceImage,
  ShotContent,
  StyleType,
} from '@green-fruit/shared';

/** 用到的那一版定稿。 */
export interface ApprovedSnapshot {
  /** 定稿的编号。 */
  approvedId: string;
  name: string;
  description: string;
  images: Pick<ReferenceImage, 'id' | 'purpose' | 'width' | 'height'>[];
}

export interface NameEntry {
  name: string;
  characterId: string;
  /** false 表示是定稿时的旧名，现在已经改了。 */
  current: boolean;
  /** true 表示是别名，不是固定称呼。 */
  alias?: boolean;
}

export interface CharacterSnapshot {
  characterId: string;
  name: string;
  /** 只在画外说话、不出场的角色没有定稿。 */
  look:
    | (ApprovedSnapshot & {
        appearance: string;
        /** 定稿时的称呼，和现在的可能不同。定稿的文字里写的是它。 */
        characterName?: string;
      })
    | null;
}

export interface LineSnapshot {
  id: string;
  characterId: string;
  text: string;
  tone: string;
  offscreen: boolean;
  /** 说之前停多久。和平常一样时不写，所以以前的快照和现在的一样。 */
  pauseMs?: number;
  /** 说完这句要多久。有配音时是真实时长，没有时按字数估计。 */
  durationMs: number;
  /** 用哪一次配音。还没有能用的配音时为 null。 */
  speech: { jobId: string; mediaId: string } | null;
}

/** 英文的拍摄说明，见 packages/shared 的 english.ts。 */
export interface EnglishSnapshot {
  /** 只写了声音时是空的，拍的时候当作没有写英文。 */
  text: string;
  sound: string;
  /** 写好之后中文又改了哪几样，写的是给人看的名称。对得上时不写；写了就不能用。 */
  stale?: string[];
}

export interface ShotSnapshot extends Omit<ShotContent, 'cast' | 'lines'> {
  id: string;
  number: number;
  /** 出场角色的编号。 */
  cast: string[];
  lines: LineSnapshot[];
  /** 没有写的时候没有这一项，所以以前的快照和现在的一样。 */
  english?: EnglishSnapshot;
}

/** 拍的时候带着的那一段标准音。一次只能带一个人的。 */
export interface SnapshotVoice {
  characterId: string;
  referenceId: string;
  mediaId: string;
}

/** 这一段用着的白模。 */
export interface PrevizSnapshot {
  id: string;
  /** 第几版。 */
  number: number;
  /** 照着哪几个镜头、各从几秒到几秒做的。 */
  shots: PrevizShot[];
  people: PrevizPerson[];
  beats: PrevizBeat[];
  /** 算好的每一帧，以后还放得出来。 */
  trackId: string;
}

/** 从哪一张开场图开始拍，见 ADR 0035。 */
export interface FilmedOpening {
  /** 出这张图的任务。 */
  jobId: string;
  /** 网页上的编号，给人看的。 */
  number: number;
  mediaId: string;
  /** 图里的人的编号，从左到右。提示词靠先后说清谁是谁。 */
  people: string[];
  /** 一起带着的空景，让地方更稳。不带的为 null。 */
  plate: string | null;
  /** 背景是这一场自己的空景，光线和天色只照它。用地点定稿图的不写，以前的快照才和现在的一样。 */
  hasOwnPlate?: true;
  /** 图里一共几个人，比 people 多的时候才写。 */
  peopleCount?: number;
}

/** 生成一段视频所依据的全部内容，不依赖具体供应商。只取自定稿和已保存的镜头。 */
export interface SegmentSnapshot {
  aspectRatio: AspectRatio;
  style: { type: StyleType; description: string };
  time: string;
  blocking: string;
  location: ApprovedSnapshot;
  /** 出场和说话的全部角色。先后决定提示词里的“人物1”“人物2”。 */
  characters: CharacterSnapshot[];
  shots: ShotSnapshot[];
  /**
   * 不用配音，画面和声音一次拍出来，照谁的标准音说，见 ADR 0032。照配音拍的没有这一项，所以以前的快照不变。有它时，台词
   * 都没有配音，时长按字数估计，语气是英文的那一句。
   */
  voice?: SnapshotVoice;
  /** 没有白模时不写，所以以前的快照和现在的一样。 */
  previz?: PrevizSnapshot;
  /**
   * 从开场图开始拍的才有，所以别的快照不变。有它时不带白模，也不带定稿的图：人和地方都照开场图里的样子。
   */
  opening?: FilmedOpening;
  /** MV 的镜头才有：拍的是歌里的哪一截，见 ADR 0039。切点在拍好的范围里挪，只是换一截放，不算过期。 */
  span?: FilmedSpan;
  /** 作品里全部角色的称呼，包括没有出场的，以及定稿时用过的旧名。 */
  names: NameEntry[];
}

/**
 * 一份内容的哈希。相同就说明内容一模一样；不同不一定真的有改动，例如程序改了字段的先后，
 * 所以不同时要用 compareSegments 细看。
 */
export const snapshotHash = (snapshot: SegmentSnapshot) => hash('md5', JSON.stringify(snapshot));
