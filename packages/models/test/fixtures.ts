import {
  type ApprovedSnapshot,
  type CharacterSnapshot,
  DEFAULT_VIDEO_MODEL_ID,
  findVideoModel,
  type SegmentSnapshot,
  type ShotSnapshot,
  type VideoModel,
} from '../src/index.ts';

export const H3 = findVideoModel(DEFAULT_VIDEO_MODEL_ID) as VideoModel;
export const { prepare } = H3;

export const picture = (id: string, purpose: ApprovedSnapshot['images'][number]['purpose']) => ({
  id,
  purpose,
  width: 1536,
  height: 2720,
});

export const person = (name: string): CharacterSnapshot => ({
  characterId: name,
  name,
  look: {
    approvedId: `${name}定稿`,
    name: '校服',
    description: '白衬衫',
    appearance: '左眼下有一颗痣',
    images: [
      picture(`${name}正面`, 'front'),
      picture(`${name}侧面`, 'side'),
      picture(`${name}脸部`, 'face'),
    ],
  },
});

export const line = (characterId: string, text: string, changes = {}) => ({
  id: text,
  characterId,
  text,
  tone: '',
  offscreen: false,
  durationMs: 1500,
  speech: { jobId: `${text}配音`, mediaId: `${text}音频` },
  ...changes,
});

export const shot = (number: number, changes: Partial<ShotSnapshot> = {}): ShotSnapshot => ({
  id: `镜头${number}`,
  number,
  durationMs: 5000,
  size: null,
  cameraMove: null,
  action: '起风',
  cameraPosition: '',
  lens: '',
  composition: '',
  eyeline: '',
  focus: '',
  cast: [],
  lines: [],
  ...changes,
});

export const segment = (changes: Partial<SegmentSnapshot> = {}): SegmentSnapshot => ({
  aspectRatio: '9:16',
  style: { type: 'anime', description: '二维' },
  time: '',
  blocking: '',
  location: {
    approvedId: '站台定稿',
    name: '旧站台',
    description: '',
    images: [picture('站台全景', 'wide')],
  },
  characters: [],
  shots: [shot(1)],
  names: ['阿栀', '陆沉', '林晚'].map((name) => ({ name, characterId: name, current: true })),
  ...changes,
});
