import { once } from 'node:events';
import { connect, createServer } from 'node:net';

/** 有没有别的程序在 127.0.0.1 的这个端口上。监听着所有地址的也算。 */
export async function isPortTaken(port: number): Promise<boolean> {
  const socket = connect({ host: '127.0.0.1', port });
  const answered = await new Promise<boolean>((resolve) => {
    socket.once('connect', () => resolve(true));
    socket.once('error', () => resolve(false));
  });
  socket.destroy();
  if (answered) return true;
  const server = createServer();
  try {
    server.listen({ host: '127.0.0.1', port, exclusive: true });
    await once(server, 'listening');
    return false;
  } catch {
    return true;
  } finally {
    server.close();
  }
}

/** 想要的被占了，就往后找第一个空的。 */
export async function findPort(wanted: number): Promise<number> {
  for (let port = wanted; port <= Math.min(65_535, wanted + 200); port += 1) {
    if (!(await isPortTaken(port))) return port;
  }
  return freePort();
}

/** 问系统要一个现在没有人用的。 */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, 'close');
  return port;
}
