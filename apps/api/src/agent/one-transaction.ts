import { AsyncLocalStorage } from 'node:async_hooks';
import type { Database } from '@green-fruit/db';
import { Kysely, PostgresDialect, type PostgresPool } from 'kysely';
import type { Pool, PoolClient } from 'pg';

type PostgresClient = Awaited<ReturnType<PostgresPool['connect']>>;

export interface OneTransaction {
  /** 在 run 里用它，全部写进同一个事务；在外面用它，和平常的数据库一样。 */
  db: Kysely<Database>;
  /** 出错就全部撤销，一处都不留。 */
  run: <T>(action: () => Promise<T>) => Promise<T>;
  /**
   * 真的做一遍，看结果，再全部撤销。只能在 run 里用，做的时候不能同时做别的。写进去过的都不会留下，也不会发出
   * 通知；锁住的也放开。
   */
  rehearse: <T>(action: () => Promise<T>) => Promise<T>;
}

/**
 * 让几个接口的写入合成一个事务：agent 的一步可能要先后调用几个接口，要么全部做好，要么什么都没有做，主人按下
 * “让它停下”时也不会留下一半。接口不用改：它们自己开的事务变成保存点，不在事务里的一条查询也包上保存点，所以
 * 某一条失败之后，照样能接着查是什么原因。
 */
export function createOneTransaction(pool: Pool): OneTransaction {
  const running = new AsyncLocalStorage<Step>();
  const db = new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: {
        options: {},
        connect: async () => {
          const step = running.getStore();
          return step ? step.connect() : pool.connect();
        },
        // 连接池由建立它的人关。
        end: async () => {},
      },
    }),
  });
  const run = async <T>(action: () => Promise<T>): Promise<T> => {
    if (running.getStore()) throw new Error('已经在一个事务里了');
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('begin');
      const result = await running.run(new Step(client), action);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback').catch((problem) => {
        broken = problem;
      });
      throw error;
    } finally {
      client.release(broken);
    }
  };
  const rehearse = async <T>(action: () => Promise<T>): Promise<T> => {
    const step = running.getStore();
    if (!step) throw new Error('不在一个事务里，不能试做');
    return step.rehearse(action);
  };
  return { db, run, rehearse };
}

/** 推迟到提交时才检查的约束，在每个保存点结束时就检查，接口才能像平常一样说明原因。 */
const CHECK_NOW = 'set constraints all immediate';
const CHECK_LATER = 'set constraints all deferred';

const REHEARSAL = 'rehearsal';

/** 一个事务里的几处写入。保存点要一个套一个，所以同时来的排队，一个结束了才开始下一个。 */
class Step {
  readonly #client: PoolClient;
  #used = 0;
  #last: Promise<void> = Promise.resolve();
  /** 接口自己开的事务正开着。 */
  #isOpen = false;

  constructor(client: PoolClient) {
    this.#client = client;
  }

  async rehearse<T>(action: () => Promise<T>): Promise<T> {
    if (this.#isOpen) throw new Error('接口的事务里不能试做');
    // 不能排队占住：里面的写入也要排。
    await this.#client.query(`savepoint ${REHEARSAL}`);
    try {
      return await action();
    } finally {
      await this.#client.query(
        `rollback to savepoint ${REHEARSAL}; release savepoint ${REHEARSAL}`,
      );
    }
  }

  /** 给接口用的一个连接，看起来是单独的。 */
  connect(): PostgresClient {
    let transaction: { name: string; done: () => void } | null = null;
    const query = async (text: string, parameters?: readonly unknown[]) => {
      if (/^(begin|start transaction)\b/i.test(text)) {
        const done = await this.#takeTurn();
        transaction = { name: await this.#save(), done };
        this.#isOpen = true;
        return { command: 'BEGIN', rowCount: 0, rows: [] };
      }
      if (transaction && /^(commit|rollback)$/i.test(text)) {
        const { name, done } = transaction;
        transaction = null;
        try {
          if (text.toLowerCase() === 'commit') await this.#keep(name);
          else await this.#undo(name);
        } finally {
          this.#isOpen = false;
          done();
        }
        return { command: text.toUpperCase(), rowCount: 0, rows: [] };
      }
      const send = () => this.#client.query(text, [...(parameters ?? [])]);
      // 接口在自己的事务里又用外面的数据库查的，等它结束就成了互相等。
      if (transaction || this.#isOpen) return send();
      const done = await this.#takeTurn();
      try {
        const name = await this.#save();
        const result = await send().catch(async (error) => {
          await this.#undo(name);
          throw error;
        });
        await this.#keep(name);
        return result;
      } finally {
        done();
      }
    };
    return { query, release: () => {} } as unknown as PostgresClient;
  }

  async #takeTurn(): Promise<() => void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const before = this.#last;
    this.#last = promise;
    await before;
    return resolve;
  }

  async #save(): Promise<string> {
    this.#used += 1;
    const name = `step_${this.#used}`;
    await this.#client.query(`savepoint ${name}`);
    return name;
  }

  async #undo(name: string): Promise<void> {
    await this.#client.query(`rollback to savepoint ${name}; release savepoint ${name}`);
  }

  async #keep(name: string): Promise<void> {
    try {
      await this.#client.query(CHECK_NOW);
    } catch (error) {
      await this.#undo(name);
      throw error;
    }
    await this.#client.query(`${CHECK_LATER}; release savepoint ${name}`);
  }
}
