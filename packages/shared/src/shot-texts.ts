/** 镜头里用文字填写的画面字段，全部可以留空。 */
export const SHOT_TEXT_FIELDS = [
  'action',
  'cameraPosition',
  'lens',
  'composition',
  'eyeline',
  'focus',
] as const;
export type ShotTextField = (typeof SHOT_TEXT_FIELDS)[number];
export const SHOT_TEXT_LABELS: Record<ShotTextField, string> = {
  action: '动作',
  cameraPosition: '机位',
  lens: '焦距和景深',
  composition: '构图',
  eyeline: '视线落点',
  focus: '焦点',
};

export const SCENE_TIME_MAX_LENGTH = 100;
export const SHOT_ACTION_MAX_LENGTH = 1000;
/** 除动作外的画面字段。 */
export const SHOT_DETAIL_MAX_LENGTH = 200;
export const BLOCKING_MAX_LENGTH = 500;
