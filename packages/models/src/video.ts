/** 一个视频模型能接受什么。写成数据，镜头和生成段的规则里不出现这些数字。 */
export interface VideoCapabilities {
  model: string;
  label: string;
  minSeconds: number;
  maxSeconds: number;
  maxPromptLength: number;
  maxImages: number;
  /** 全部参考文件，包括图片和音频。 */
  maxFiles: number;
  /** 这么多张以内的参考图不另外收费。 */
  freeImages: number;
  minAudioSeconds: number;
  maxAudioSeconds: number;
  image: { minSide: number; maxRatio: number };
}
