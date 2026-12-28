import type { SessionStore } from '@fastify/session';
import type { Database } from '@green-fruit/db';
import type { Session } from 'fastify';
import { type Kysely, sql } from 'kysely';

/**
 * 把 @fastify/session 的会话存进 PostgreSQL。会话编号的生成、签名和更换都由插件负责。
 * Cookie 里的编号带有 SESSION_SECRET 的签名，只拿到这张表的内容无法伪造登录。
 */
export function createSessionStore(db: Kysely<Database>): SessionStore {
  const values = (session: Session) => {
    if (!session.userId || !session.cookie.expires) throw new Error('只保存已登录的会话');
    return {
      user_id: session.userId,
      data: JSON.stringify(session),
      expires_at: session.cookie.expires,
    };
  };

  return {
    get(id, callback) {
      db.selectFrom('sessions')
        .select('data')
        .where('id', '=', id)
        .where('expires_at', '>', sql<Date>`now()`)
        .executeTakeFirst()
        .then(
          (row) => callback(null, (row?.data as unknown as Session | undefined) ?? null),
          callback,
        );
    },

    set(id, session, callback) {
      const insert = async () => {
        await db.deleteFrom('sessions').where('expires_at', '<=', sql<Date>`now()`).execute();
        await db
          .insertInto('sessions')
          .values({ id, ...values(session) })
          .execute();
      };
      insert().then(() => callback(), callback);
    },

    // 只更新仍然存在、且没有被换过的会话，这样并发请求不会让已退出或已停用的会话复活。
    compareAndSet(id, expectedGeneration, session, callback) {
      // 会话刚好过期时，插件会换成一个没有登录者的新会话。不保存它，直接删掉旧的。
      if (!session.userId) return this.destroy(id, callback);
      const update = async () => {
        const result = await db
          .updateTable('sessions')
          .set(values(session))
          .where('id', '=', id)
          .where(
            sql`coalesce(data #>> '{__fastifySessionMetadata,generation}', id)`,
            '=',
            expectedGeneration,
          )
          .executeTakeFirst();
        if (result.numUpdatedRows === 0n) {
          throw Object.assign(new Error('会话不存在或已更换'), { code: 'ENOENT' });
        }
      };
      update().then(() => callback(), callback);
    },

    destroy(id, callback) {
      db.deleteFrom('sessions')
        .where('id', '=', id)
        .execute()
        .then(() => callback(), callback);
    },
  };
}
