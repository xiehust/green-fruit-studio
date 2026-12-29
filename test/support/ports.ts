import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';

/** 问系统要一个现在没有人用的端口，只看 127.0.0.1。 */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}
