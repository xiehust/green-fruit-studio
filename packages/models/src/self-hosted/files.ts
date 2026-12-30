import { randomUUID } from 'node:crypto';
import type { MaterialFile } from '../video.ts';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
};
/** 第几份参考素材上传时的文件名。 */
export const imageName = (index: number, { contentType }: Pick<MaterialFile, 'contentType'>) =>
  `reference-${index + 1}.${EXTENSIONS[contentType] ?? 'png'}`;

/** 表单里的一份文件。 */
export interface FormFile {
  field: string;
  name: string;
  blob: Blob;
}

/**
 * 拼一个表单，文字一个字不改。FormData 会把文字里的换行都换成 \r\n，模型收到的提示词就和写的、存下来的不一样。
 * 字段名和文件名都是程序写的，不用转义。
 */
export function toMultipart(fields: Record<string, string>, files: readonly FormFile[]): Blob {
  // Blob 会把类型变成小写，所以分隔线也只用小写。
  const boundary = `form-${randomUUID()}`;
  const open = `--${boundary}\r\ncontent-disposition: form-data; name=`;
  return new Blob(
    [
      ...Object.entries(fields).map(([name, value]) => `${open}"${name}"\r\n\r\n${value}\r\n`),
      ...files.flatMap(({ field, name, blob }) => [
        `${open}"${field}"; filename="${name}"\r\ncontent-type: ${blob.type}\r\n\r\n`,
        blob,
        '\r\n',
      ]),
      `--${boundary}--\r\n`,
    ],
    { type: `multipart/form-data; boundary=${boundary}` },
  );
}
