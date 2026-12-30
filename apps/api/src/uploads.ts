import { createReadStream } from 'node:fs';
import { rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ResultFile } from '@green-fruit/jobs';
import {
  type AudioVideoInfo,
  type MediaStore,
  StorageFullError,
  UnsuitableMediaError,
} from '@green-fruit/media';
import type { ApiErrorCode } from '@green-fruit/shared';
import { ApiError } from './errors.ts';

/**
 * 把人上传的声音转成 WAV 并写好文件，返回转好之后的真实内容。convert 按内容判断能不能用，不能用时回答 unsuitable。
 * content 可以边收边写。之后写库出错时多出的文件，由 media:clean 清理。
 */
export async function storeUpload<Info extends AudioVideoInfo>(
  media: MediaStore,
  content: Uint8Array | AsyncIterable<Uint8Array>,
  convert: (path: string, output: string) => Promise<Info>,
  unsuitable: ApiErrorCode,
): Promise<Info & Pick<ResultFile, 'mediaId' | 'byteSize'>> {
  const directory = await media.createTemporary();
  try {
    const source = join(directory, 'upload');
    const output = join(directory, 'converted.wav');
    await writeFile(source, content);
    const info = await convert(source, output);
    const mediaId = crypto.randomUUID();
    await media.write(mediaId, createReadStream(output));
    return { ...info, mediaId, byteSize: (await stat(output)).size };
  } catch (error) {
    if (error instanceof UnsuitableMediaError) throw new ApiError(400, unsuitable, error.message);
    const isFull =
      error instanceof StorageFullError ||
      ['ENOSPC', 'EDQUOT'].includes((error as NodeJS.ErrnoException).code ?? '');
    if (!isFull) throw error;
    // 用 413，不用 5xx：界面把 5xx 当作“不确定有没有成功”，而这里确定没有保存。
    throw new ApiError(413, 'storage_full', '服务器的存储空间不够，请联系管理员');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
