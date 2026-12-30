import type { Database } from '@green-fruit/db';
import type { Work } from '@green-fruit/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { Call } from '../agent/call.ts';
import { ApiError } from '../errors.ts';
import { createSamples } from '../samples/create.ts';

/**
 * 还没有作品的人，点一下就建好两部示例作品，看看做出来是什么样。示例要设置预算上限，所以只有管理员能建。
 *
 * 建的时候照样经过网页用的那些接口，用的是点的那个人自己的登录，所以没有另外的规矩。里面的内容要一两分钟，作品建好
 * 就先回答，其余的在后面接着建，网页会自己跟着变。中途重启的话停在那里，把建到一半的删掉再来一次就行。
 */
export function sampleRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  let isCreating = false;
  app.post('/api/samples', { config: { adminOnly: true } }, async (request, reply) => {
    if (isCreating) throw new ApiError(409, 'not_ready', '示例作品正在建，等一会儿就好');
    isCreating = true;
    try {
      // 归档的不在首页，混不到一起。
      const existing = await db
        .selectFrom('works')
        .select('id')
        .where('archived_at', 'is', null)
        .limit(1)
        .executeTakeFirst();
      if (existing) {
        throw new ApiError(409, 'not_ready', '已经有作品了。为了不混在一起，没有建示例作品');
      }
      const { works, filling } = await createSamples(callAs(app, request));
      filling
        .catch((error) => request.log.error({ err: error }, '示例作品没有建完'))
        .finally(() => {
          isCreating = false;
        });
      reply.code(201);
      return works satisfies Work[];
    } catch (error) {
      isCreating = false;
      throw error;
    }
  });
}

/** 用这个请求的登录接着发请求，和他的浏览器自己发一样。 */
const callAs = (app: FastifyInstance, { headers }: FastifyRequest): Call => {
  const { host, origin, cookie } = headers;
  const own = Object.fromEntries(
    Object.entries({ host, origin, cookie }).flatMap(([name, value]) =>
      value ? [[name, value]] : [],
    ),
  );
  return async (method, url, body) => {
    const isFile = Buffer.isBuffer(body);
    const response = await app.inject({
      method,
      url,
      headers: { ...own, ...(isFile ? { 'content-type': 'application/octet-stream' } : {}) },
      ...(body ? { payload: body } : {}),
    });
    if (response.statusCode >= 400) throw new Error(response.json().message);
    return response.body ? response.json() : (undefined as never);
  };
};
