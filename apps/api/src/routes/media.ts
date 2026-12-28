import type { Database } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { ApiError } from '../errors.ts';
import { idParamsSchema } from './settings.ts';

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

    const content = await media.read(file.id);
    if (!content) {
      request.log.error({ mediaId: file.id }, '媒体文件有记录，但在磁盘上找不到');
      throw new ApiError(404, 'not_found', '这个文件在服务器上找不到了，请联系管理员');
    }
    return (
      reply
        .header('content-type', file.content_type)
        .header('content-length', file.byte_size)
        .header('content-disposition', 'inline')
        // 类型只能是检查过的图片。即使有人想办法让浏览器把它当成网页，也不能执行脚本或读取数据。
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; frame-ancestors 'none'; sandbox")
        .send(content)
    );
  });
}
