import { isIP } from 'node:net';
import { parseEnv } from 'node:util';
import type { Database } from '@green-fruit/db';
import type { Kysely } from 'kysely';
import { readIfExists } from './files.ts';
import type { Home } from './home.ts';

/** 环境变量里和 AWS 有关的，只要名字，不要内容，里面可能有密钥。 */
export const awsNames = (env: Record<string, string | undefined>): string[] =>
  Object.keys(env)
    .filter((name) => name.startsWith('AWS_') && env[name])
    .toSorted();

/** 用机器自己的 AWS 身份连接、没有另外填密钥的。停用的不算。 */
export const providersOnAws = async (db: Kysely<Database>): Promise<string[]> =>
  (
    await db
      .selectFrom('providers')
      .select('name')
      .where('auth', '=', 'aws')
      .where('disabled_at', 'is', null)
      .orderBy('name')
      .execute()
  ).map(({ name }) => name);

const isLoopback = (host: string) =>
  host === 'localhost' || host === '[::1]' || (isIP(host) === 4 && host.startsWith('127.'));

/** 填的地址是本机，或者要专门放行才能用的内网地址。 */
function isNearby(url: string, allowed: string[]): boolean {
  const { hostname, host, port, protocol } = new URL(url);
  const full = port ? host : `${host}:${protocol === 'https:' ? 443 : 80}`;
  return isLoopback(hostname) || allowed.includes(full);
}

/**
 * 换一台电脑就可能用不了的：靠这台电脑自己的身份，或者连着这台电脑、它旁边的机器的。搬走时和恢复好之后都要说。
 */
export async function describeLeftBehind(db: Kysely<Database>, home: Home): Promise<string[]> {
  const options = parseEnv(readIfExists(home.options) ?? '') as Record<string, string>;
  const allowed = (options.MODEL_ALLOWED_HOSTS ?? '').split(',').map((one) => one.trim());
  const rows = await db
    .selectFrom('providers')
    .select(['name', 'protocol', 'base_url'])
    .where('disabled_at', 'is', null)
    .where('base_url', 'is not', null)
    .orderBy('name')
    .execute();
  const lines: string[] = [];
  const onAws = await providersOnAws(db);
  if (onAws.length > 0) {
    lines.push(
      `${onAws.join('、')}：用原来那台电脑自己的 AWS 身份连接，没有保存密钥，所以带不过来。在新电脑上打开网页的“模型”，把它的鉴权方式改成“Authorization: Bearer”，填一个 Bedrock 的 API 密钥；或者在新电脑上设好 AWS，再把 AWS_PROFILE 写进新电脑的 ~/.green-fruit/data/options.env`,
    );
  }
  for (const { name, protocol, base_url } of rows) {
    const url = base_url ?? '';
    if (protocol === 'self_hosted_magi') {
      lines.push(
        `${name}：是你自己部署的机器，地址是 ${url}。要在新电脑上也连得到它：用 SSH 转发到本机的，在新电脑上重新打开转发；只放行了原来那台电脑的，也放行新电脑。地址变了，到“模型”里改`,
      );
    } else if (isNearby(url, allowed)) {
      lines.push(
        `${name}：地址是 ${url}，是原来那台电脑或者它旁边的机器上的。新电脑上没有的话，到“模型”里改地址或者停用`,
      );
    }
  }
  const aws = awsNames(options);
  if (aws.length > 0) {
    lines.push(
      `options.env 里有 AWS 的设置：${aws.join('、')}。照原样带过去了，新电脑上没有同名的配置就用不了，要改`,
    );
  }
  return lines;
}
