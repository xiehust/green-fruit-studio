import type { MaterialFile } from '../video.ts';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
/** 第几张参考图上传时的文件名。 */
export const imageName = (index: number, { contentType }: Pick<MaterialFile, 'contentType'>) =>
  `image-${index + 1}.${EXTENSIONS[contentType] ?? 'png'}`;
