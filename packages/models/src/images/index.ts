/** 真实的图片模型：Bedrock 上的 Stability。会联网，只在服务器上用。 */
export { createStabilityVendor } from './bedrock.ts';
export {
  type ChosenImageModel,
  chooseImageModel,
  type ImageJobIdentity,
  openImageVendor,
} from './open.ts';
