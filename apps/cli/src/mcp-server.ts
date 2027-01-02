import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolResult, ToolSpec } from '@green-fruit/api/agent';
import { CLIENT_INFO_META_KEY, Server, type ServerContext } from '@modelcontextprotocol/server';
import { StdioServerTransport, serveStdio } from '@modelcontextprotocol/server/stdio';
import { AgentDoor, type AgentFile, DoorClosedError } from './agent-door.ts';
import { agentSocketOf, type Home, PROGRAM_ROOT } from './home.ts';
import { introduce, type Opening } from './mcp.ts';
import { readLocalTools, readOwnTools, START } from './mcp-tools.ts';
import { Problem } from './problem.ts';

const NOT_RUNNING =
  'studio 没有在运行，可能是主人停下了它。主人现在要用的话，用 start_studio 启动，再试一次；不确定就先问。';

const say = (text: string, isError = false): ToolResult => ({
  isError,
  content: [{ type: 'text', text }],
});

/**
 * 给 Claude Code、Codex 用的 MCP 服务：从标准输入输出和它们说话，从 socket 和 studio 说话，自己什么都不决定。最开始的
 * 两问已经由 opening 应答，见 mcp.ts。
 *
 * 工具的清单由正在运行的 studio 给，没有在运行时用这一份程序里的，两份平常是同一版。只有启动 studio、和只读主人给的小说
 * 是它自己做的；主人电脑上的音乐和视频也由它读，再和那一步一起交过去。
 */
export async function serveMcp(home: Home, opening: Opening, ended: Promise<void>): Promise<void> {
  const door = new AgentDoor(agentSocketOf(home));
  const local = readLocalTools();
  const isLocal = new Set(local.map(({ name }) => name));
  const listTools = async (): Promise<ToolSpec[]> =>
    door.tools().then((tools) => [...local, ...tools], readOwnTools);
  opening.handOver();
  /** 上次给出去的清单。更新之后可能不一样，要请它重新读。 */
  let listed = opening.listed && JSON.stringify(opening.listed);

  const { promise: closed, resolve: close } = Promise.withResolvers<void>();
  const create = () => {
    const { info, options } = introduce();
    const server = new Server(info, options);
    const announceChanges = async () => {
      if (!listed || JSON.stringify(await listTools()) === listed) return;
      await server.sendToolListChanged().catch(() => {});
    };
    server.oninitialized = () => void announceChanges();
    server.setRequestHandler('tools/list', async () => {
      const tools = await listTools();
      listed = JSON.stringify(tools);
      return { tools };
    });
    server.setRequestHandler('tools/call', async ({ params }, context) => {
      const { name, arguments: input } = params;
      if (name === START.name) {
        const result = await startStudio(home, door);
        if (!result.isError) await announceChanges();
        return { ...result };
      }
      if (isLocal.has(name)) {
        // 用到时才加载，它要用拆剧本的那些程序。
        const { runNovelTool } = await import('./novel/tools.ts');
        return { ...(await runNovelTool(name, input, home.root)) };
      }
      try {
        if (name === IMPORT) {
          const call = (own: unknown, file: AgentFile) =>
            door.call(clientOf(server, context), name, own, file, IMPORT_TIMEOUT_MS);
          return { ...(await importVideos(home, input, call)) };
        }
        const given = await withMusic(home, name, input);
        return { ...(await door.call(clientOf(server, context), name, ...given)) };
      } catch (error) {
        if (error instanceof Problem) return { ...say(`没有做。${error.message}`, true) };
        if (error instanceof DoorClosedError) return { ...say(NOT_RUNNING, true) };
        console.error(`${name} 没有做成`, error);
        return {
          ...say('和 studio 说话时出错了。先用 start_studio 看它在不在运行，再试一次', true),
        };
      }
    });
    server.onclose = () => close();
    return server;
  };
  const handle = serveStdio(create, {
    transport: new StdioServerTransport(opening.input, opening.output),
    onerror: (error) => console.error(error.message),
  });
  await Promise.race([ended, closed]);
  door.close();
  await handle.close().catch(() => {});
}

/**
 * 放进成片的音乐在主人的电脑上，由这里读：它由 agent 启动，用的是主人已经给终端的权限，后台的网页服务多半没有。路径只在
 * 这里用，交给 studio 的是文件名和内容。
 */
async function withMusic(
  home: Home,
  name: string,
  input: unknown,
): Promise<[input: unknown, file?: AgentFile]> {
  const { music } = (input ?? {}) as { music?: { file?: unknown } | null };
  if (name !== 'edit_final' || typeof music?.file !== 'string') return [input];
  const { readOwnerMusic } = await import('./novel/owner-file.ts');
  const file = await readOwnerMusic(music.file, home.root);
  return [{ ...(input as object), music: { ...music, file: file.name } }, file];
}

const IMPORT = 'import_videos';
/** 转换一个视频，FFmpeg 每一步最多 5 分钟，前后还要各看一遍。比它等得久，studio 自己会说为什么没有做成。 */
const IMPORT_TIMEOUT_MS = 15 * 60_000;

/**
 * 一次给很多个镜头导入视频：文件大，一个一个地读、一个一个地交，每个都是主人看得到的一步，中间断了，做好的都在。一个不行
 * 不影响别的，最后合在一起说。
 */
export async function importVideos(
  home: Home,
  input: unknown,
  call: (input: unknown, file: AgentFile) => Promise<ToolResult>,
): Promise<ToolResult> {
  const { videos, ...rest } = (input ?? {}) as { videos?: { shotId?: unknown; file?: unknown }[] };
  const given = Array.isArray(videos) ? videos : [];
  if (given.length === 0 || given.some((one) => typeof one?.file !== 'string')) {
    return say('没有做。videos 要写明每个镜头的 shotId 和 file', true);
  }
  const { readOwnerVideo } = await import('./novel/owner-file.ts');
  const { formatAgentData, readAgentData } = await import('@green-fruit/shared');
  const results: ToolResult[] = [];
  for (const [index, { file: path, ...video }] of given.entries()) {
    try {
      const file = await readOwnerVideo(path as string, home.root);
      results.push(await call({ ...rest, videos: [{ ...video, file: file.name }] }, file));
    } catch (error) {
      results.push(say(`第 ${index + 1} 个${whyNotImported(error)}`, true));
      // studio 已经停了，后面的也交不进去。前面做好的照样要说。
      if (error instanceof DoorClosedError) {
        const left = given.length - index - 1;
        if (left > 0) results.push(say(`后面 ${left} 个没有交。`, true));
        break;
      }
    }
  }
  const failed = given.length - results.filter(({ isError }) => !isError).length;
  const next =
    '请主人在分镜页看一遍，他说用哪几个，再用 choose_candidate 选用；从第几秒开始、放多久用 edit_final。';
  const sum = `导入了 ${given.length - failed} 个${failed > 0 ? `，${failed} 个没有导成，原因在下面` : ''}。${next}`;
  // 和别的工具一样，第一段是说明，第二段是作品里的内容，合在一起。
  const textOf = ({ content: [first] }: ToolResult) => (first?.type === 'text' ? first.text : '');
  const made = results.flatMap(({ isError, content: [, second] }) =>
    !isError && second?.type === 'text' ? readAgentData(second.text) : [],
  );
  return {
    isError: failed === given.length,
    content: [
      { type: 'text', text: [sum, ...results.map(textOf)].join('\n') },
      ...(made.length > 0
        ? [{ type: 'text' as const, text: formatAgentData({ videos: made }) }]
        : []),
    ],
  };
}

/** 一个没有导成的原因。没有收到回答的，studio 可能还在做，所以不能说成没有导入；再交一次不会多出一份。 */
function whyNotImported(error: unknown): string {
  if (error instanceof Problem) return `没有导入。${error.message}`;
  if (error instanceof DoorClosedError) return `没有做完，不确定有没有导成。${NOT_RUNNING}`;
  console.error('导入视频没有收到回答', error);
  return '没有收到回答，不确定有没有导成。先用 read_shot 看有没有多出这个候选，没有就再交一次，不会多出一份';
}

/** 是哪一家的。只用来显示。新的协议每次请求都带着，旧的只在刚连上时说一次。 */
function clientOf(server: Server, context: ServerContext): { name: string; version: string } {
  const envelope = context.mcpReq.envelope as Record<string, unknown> | undefined;
  const client = (envelope?.[CLIENT_INFO_META_KEY] ?? server.getClientVersion()) as
    | { name?: string; version?: string }
    | undefined;
  return { name: client?.name ?? 'agent', version: client?.version ?? '' };
}

/** 执行一次 gfs start，用装好的现在那一版：这个进程可能是更新之前就开着的。 */
async function startStudio(home: Home, door: AgentDoor): Promise<ToolResult> {
  // 用到时才加载，见 main.ts。
  const { isInstalled } = await import('./start.ts');
  const { commandOf } = await import('./programs.ts');
  if (!isInstalled(home)) {
    return say(
      '这台电脑上还没有装好 studio。请主人照 https://github.com/xiehust/green-fruit-studio/blob/main/docs/install.md 装好，再开一个新的对话。',
      true,
    );
  }
  const command = existsSync(commandOf(home))
    ? [commandOf(home), 'start']
    : [process.execPath, join(PROGRAM_ROOT, 'apps/cli/src/main.ts'), 'start'];
  const [file = '', ...args] = command;
  const { promise, resolve } = Promise.withResolvers<{ code: number; output: string }>();
  let output = '';
  const child = spawn(file, args, {
    env: { ...process.env, GREEN_FRUIT_HOME: home.root },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
  }
  child.once('error', (error) => resolve({ code: 1, output: error.message }));
  child.once('close', (code) => resolve({ code: code ?? 1, output }));
  const { code } = await promise;
  if (code !== 0) return say(`没有启动成功：\n${output.trim()}`, true);
  if (!(await door.isOpen())) {
    return say(
      `studio 启动了，但是没有打开给你用的门，原因在日志里，请主人执行 gfs logs api 看一下。\n${output.trim()}`,
      true,
    );
  }
  const { needsSignIn } = await import('./settings.ts');
  const open = needsSignIn(home) ? '打开、登录' : '打开';
  return say(
    `${output.trim()}\n\n把上面的网址原样告诉主人，请他${open}，放在旁边看着。你不要打开网页，也不要自己调用网页的接口。下一步用 studio_status。`,
  );
}
