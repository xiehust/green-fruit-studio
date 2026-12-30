import type { ImageEndpoint, ImageModel } from './image.ts';

/** 提示词里一张图的写法。 */
const markOf = (number: number) => `<Picture ${number}>`;

const ENDPOINT: ImageEndpoint = {
  // 任务靠它认出是哪一个，所以不能和官方的重名。
  model: 'self-hosted-h3-image',
  label: '自部署 H3-Image',
  cents: 0,
};

/**
 * 自己部署的 MiniMax-H3-Image。和官方的是同一个模型，所以底图、参考图和中文提示词的用法都一样，只有两处不同：
 * 官方的接口收“图1”，开源的只认 <Picture 1>；开源的不改写提示词。依据见 docs/research/minimax-h3-self-hosted.md。
 */
export const SELF_HOSTED_H3_IMAGE: ImageModel = {
  id: 'self-hosted:h3-image',
  label: ENDPOINT.label,
  simulated: false,
  free: true,
  protocol: 'self_hosted_h3_image',
  // 能带参考图，不收钱。
  referenceCents: 0,
  region: '自己的机器',
  priceNote: 'studio 不另外计费，机器的费用按你自己的开机时间算',
  consoleUrl: null,
  uploadNote: null,
  markOf,
  operations: {
    ...{ sheet: ENDPOINT, place: ENDPOINT, angle: ENDPOINT },
    ...{ recolor: ENDPOINT, edit: ENDPOINT },
  },
};
