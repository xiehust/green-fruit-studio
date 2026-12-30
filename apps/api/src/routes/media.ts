import type { Database } from '@green-fruit/db';
import {
  type ByteRange,
  createThumbnails,
  type MediaStore,
  NoPictureError,
} from '@green-fruit/media';
import { THUMBNAIL_STEP_MS, THUMBNAIL_WIDTHS } from '@green-fruit/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { ApiError } from '../errors.ts';
import { onClosed } from '../on-closed.ts';
import { idParamsSchema } from './settings.ts';

const thumbnailQuerySchema = z.strictObject({
  width: z.coerce.number().pipe(z.literal(THUMBNAIL_WIDTHS, '小图没有这种宽度')),
  /** 从视频的哪里取，单位是毫秒。 */
  at: z.coerce.number().pipe(z.int().min(0).multipleOf(THUMBNAIL_STEP_MS)).default(0),
});

/** 读取媒体文件，和其他接口一样必须先登录。 */
export function mediaRoutes(
  app: FastifyInstance,
  { db, media }: { db: Kysely<Database>; media: MediaStore },
) {
  app.get('/api/media/:id', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const file = await db
      .selectFrom('media_files')
      .select(['id', 'content_type', 'byte_size'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!file) throw new ApiError(404, 'not_found', '没有这个文件');

    return sendMedia(request, reply, media, {
      id: file.id,
      contentType: file.content_type,
      byteSize: file.byte_size,
    });
  });

  const thumbnails = createThumbnails(media);
  app.get('/api/media/:id/thumbnail', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const { width, at } = thumbnailQuerySchema.parse(request.query);
    const file = await db
      .selectFrom('media_files')
      .select(['id', 'content_type', 'duration_ms'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!file) throw new ApiError(404, 'not_found', '没有这个文件');
    // 只有视频里真有的那些地方，缓存才不会没完没了。图片没有先后。
    if (at > 0 && at >= (file.duration_ms ?? 0)) {
      throw new ApiError(404, 'not_found', '视频没有这么长');
    }

    // 媒体文件写好后不再变，所以小图也不变。浏览器可以留着，但每次都来问一声：退出登录之后，
    // 或者文件已经删掉时，就不再给看。
    const tag = `"${id}-${width}-${at}"`;
    reply.header('etag', tag).header('cache-control', 'private, no-cache');
    if (request.headers['if-none-match'] === tag) return reply.code(304).send();
    const gone = new AbortController();
    onClosed(reply, () => gone.abort());
    try {
      const media = { id, contentType: file.content_type };
      const bytes = await thumbnails.read(media, { width, atMs: at }, gone.signal);
      return sealed(reply).header('content-type', 'image/webp').send(bytes);
    } catch (error) {
      reply.removeHeader('etag').header('cache-control', 'no-store');
      if (error instanceof NoPictureError) throw new ApiError(404, 'not_found', error.message);
      // 人已经走了，没有人在等这个回答。
      if (!gone.signal.aborted) {
        request.log.error({ mediaId: id, err: error }, '没有做成小图');
      }
      throw new ApiError(404, 'not_found', '这个文件的小图做不出来');
    }
  });
}

/** 类型只能是检查过的图片、音频和视频。即使有人想办法让浏览器把它当成网页，也不能执行脚本或读取数据。 */
const sealed = (reply: FastifyReply) =>
  reply
    .header('content-disposition', 'inline')
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "default-src 'none'; frame-ancestors 'none'; sandbox");

/**
 * 传出一个文件，支持只读其中一段。contentType 必须是检查内容得到的，不能用供应商或用户说的。saveAs 是存到电脑上叫什么
 * 名字，写了浏览器就下载，不打开。
 */
export async function sendMedia(
  request: FastifyRequest,
  reply: FastifyReply,
  media: MediaStore,
  file: { id: string; contentType: string; byteSize: number; saveAs?: string },
) {
  const range = parseRange(request.headers.range, file.byteSize);
  if (range === 'unsatisfiable') {
    reply.header('content-range', `bytes */${file.byteSize}`);
    throw new ApiError(416, 'request_failed', '请求的范围超出了文件');
  }
  const content = await media.read(file.id, range ?? undefined);
  if (!content) {
    request.log.error({ mediaId: file.id }, '媒体文件有记录，但在磁盘上找不到');
    throw new ApiError(404, 'not_found', '这个文件在服务器上找不到了，请联系管理员');
  }
  if (range) {
    reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${file.byteSize}`);
  }
  sealed(reply);
  if (file.saveAs) reply.header('content-disposition', asAttachment(file.saveAs));
  return (
    reply
      .header('content-type', file.contentType)
      .header('content-length', range ? range.end - range.start + 1 : file.byteSize)
      // 浏览器播放视频时按需要一段一段地读，拖动进度条也靠它。
      .header('accept-ranges', 'bytes')
      .send(content)
  );
}

/** 名字里有中文时，按标准另外写一份编码过的；老的写法里只留英文和数字。 */
function asAttachment(name: string): string {
  const plain = name.replace(/[^\w.-]+/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (one) => `%${one.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

/**
 * 只支持一段，多段的按没有写处理，返回整个文件，标准允许这样做。
 * 返回 null 表示要整个文件。
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  const [first, last] = [match?.[1] ?? '', match?.[2] ?? ''];
  if (first === '' && last === '') return null;
  // bytes=-500 是最后 500 个字节。
  const start = first === '' ? Math.max(0, size - Number(last)) : Number(first);
  const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (first !== '' && last !== '' && Number(last) < Number(first)) return null;
  return start > end ? 'unsatisfiable' : { start, end };
}
