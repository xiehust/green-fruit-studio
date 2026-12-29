import { userInfo } from 'node:os';

/**
 * 通过 SSH 登录在用的机器，网页在自己的电脑上打不开，要转发。返回在自己电脑上执行的命令；不是通过 SSH 登录
 * 的返回 null。
 */
export function forwardCommand(port: number, env: NodeJS.ProcessEnv = process.env): string | null {
  // “我的地址 我的端口 这台机器的地址 这台机器的端口”。
  const [, , address, sshPort] = env.SSH_CONNECTION?.split(' ') ?? [];
  if (!address || !sshPort) return null;
  const other = sshPort === '22' ? '' : ` -p ${sshPort}`;
  return `ssh -N -L ${port}:127.0.0.1:${port}${other} ${userInfo().username}@${address}`;
}

export function describeAddress(port: number, env?: NodeJS.ProcessEnv): string {
  const command = forwardCommand(port, env);
  const url = `http://127.0.0.1:${port}`;
  if (!command) return `请在浏览器里打开：${url}`;
  return [
    '你是通过 SSH 登录这台机器的。请在自己的电脑上另开一个终端，执行下面这一条，不要关掉它：',
    `  ${command}`,
    `（平时登录用别的名字或地址的，把最后一段换成你平时用的）`,
    `然后在自己电脑的浏览器里打开：${url}`,
    `提示端口被占用时，把第一个 ${port} 换成别的数字，网址里的也一起换。`,
  ].join('\n');
}
