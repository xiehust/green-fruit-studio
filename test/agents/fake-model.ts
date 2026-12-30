import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ToolResult } from '../../apps/api/src/agent/index.ts';
import { readResult, type Said } from '../support/agent-result.ts';

/** 一家的说法：MCP 工具在它那里叫什么，它把结果怎样写进下一次请求。 */
type Vendor = 'anthropic' | 'openai';

interface Call {
  /** 只有 Codex 的 MCP 工具有。 */
  namespace?: string;
  name: string;
  input: object;
}
type Reply = { call: Call } | { text: string };
// biome-ignore lint/suspicious/noExplicitAny: 两家的请求格式不同，只取要看的几项。
type Body = any;

/** 这一轮对话里，假的模型能做的事。 */
export interface Turn {
  /** 主人说的话，和系统放进对话里的全部内容。 */
  request: string;
  /** 给模型看的工具。 */
  tools: string[];
  /** 调用 studio 的一个工具，等它的结果。 */
  // biome-ignore lint/suspicious/noExplicitAny: 每个工具回答的内容不同。
  use: <T = any>(name: string, input?: object) => Promise<Said<T>>;
  /** 调用它自己带的工具，返回结果的原样文字。 */
  own: (name: string, input: object) => Promise<string>;
}
/** 一轮对话：做完之后返回最后对主人说的话。 */
export type Play = (turn: Turn) => Promise<string>;

/**
 * 假的模型服务，只监听本机。不调用任何模型：每问一次，就照写好的一步回一个工具调用，再从下一次请求里取出结果。
 * 用来驱动真的 Claude Code 和 Codex。
 */
export async function startFakeModel(vendor: Vendor) {
  let count = 0;
  let play: Play | null = null;
  let waiting: ((body: Body) => void) | null = null;
  let answer = Promise.withResolvers<Reply>();
  const problems: string[] = [];
  /** 每一步的回答，出错时一起写出来。 */
  const calls: string[] = [];

  function start(body: Body) {
    const current = play;
    if (!current) throw new Error('没有写好的一轮');
    play = null;
    const step = async (call: Call): Promise<ToolResult> => {
      const { promise, resolve } = Promise.withResolvers<Body>();
      waiting = resolve;
      answer.resolve({ call });
      return lastResult(await promise);
    };
    const turn: Turn = {
      request: JSON.stringify(body),
      tools: toolNames(body),
      use: async (name, input = {}) => {
        const { isError, content } = await step(studioCall(vendor, name, input));
        // 图旁边的说明是 Claude Code 加的。
        const own = content.filter((one) => one.type !== 'text' || !one.text.startsWith('[Image'));
        const said = readResult<never>({ isError, content: own });
        // Codex 不说有没有出错，所以要数据的地方拿不到时，把它说的写出来。
        calls.push(`${name}：${said.text.slice(0, 300)}`);
        // 插件的服务启动得慢时，Codex 就当没有这些工具，也不说。
        if (/^unsupported call/.test(said.text)) {
          throw new Error(`这一句里 Codex 没有 ${name}，多半是 gfs mcp 应答得太晚`);
        }
        return said;
      },
      own: async (name, input) =>
        (await step({ name, input })).content
          .map((one) => (one.type === 'text' ? one.text : ''))
          .join('\n'),
    };
    current(turn).then(
      (text) => answer.resolve({ text }),
      (error) => {
        problems.push(`${error?.stack ?? error}\n${calls.join('\n')}`);
        answer.resolve({ text: '没有做成' });
      },
    );
  }

  async function reply(request: IncomingMessage, response: ServerResponse) {
    let raw = '';
    for await (const chunk of request.setEncoding('utf8')) raw += chunk;
    const json = (value: unknown) =>
      response.setHeader('content-type', 'application/json').end(JSON.stringify(value));
    if (request.method !== 'POST') return json({ object: 'list', data: [], models: [] });
    const body: Body = JSON.parse(raw || '{}');
    if (request.url?.includes('count_tokens')) return json({ input_tokens: 10 });
    count += 1;
    const send = vendor === 'openai' ? sendOpenAI : sendAnthropic;
    // 起标题之类的旁支请求没有工具。
    if (!body.tools?.length) return send(response, body, { text: '完成' }, count);
    answer = Promise.withResolvers();
    const next = waiting;
    waiting = null;
    if (next) next(body);
    else if (play) start(body);
    else answer.resolve({ text: '完成' });
    return send(response, body, await answer.promise, count);
  }
  const server = createServer((request, response) => {
    reply(request, response).catch((error) => {
      problems.push(String(error?.stack ?? error));
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    problems,
    /** 下一句话来的时候照它做。 */
    play: (next: Play) => {
      play = next;
      waiting = null;
    },
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

const studioCall = (vendor: Vendor, name: string, input: object): Call =>
  vendor === 'openai'
    ? { namespace: 'mcp__studio', name, input }
    : { name: `mcp__plugin_green-fruit_studio__${name}`, input };

const toolNames = (body: Body): string[] =>
  body.tools.flatMap((tool: Body) =>
    tool.type === 'namespace'
      ? tool.tools.map((one: Body) => `${tool.name}__${one.name}`)
      : [tool.name ?? tool.type],
  );

/** 最近一次工具的结果，写成 MCP 的样子。 */
function lastResult(body: Body): ToolResult {
  if (body.messages) {
    const blocks = body.messages.flatMap((one: Body) =>
      Array.isArray(one.content) ? one.content : [],
    );
    const { content, is_error } = blocks.findLast((one: Body) => one.type === 'tool_result');
    const list = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    return {
      isError: is_error === true,
      content: list.map((one: Body) =>
        one.type === 'image'
          ? { type: 'image', data: one.source.data, mimeType: one.source.media_type }
          : one,
      ),
    };
  }
  const { output } = body.input.findLast((one: Body) => one.type === 'function_call_output');
  const all = typeof output === 'string' ? [{ type: 'input_text', text: output }] : output;
  // 最前面是 Codex 自己加的用时。
  const list = all.filter(({ text }: Body) => !/^Wall time: .*\nOutput:$/.test(text));
  return {
    isError: false,
    content: list.map((one: Body) => {
      if (one.type !== 'input_image') return { type: 'text', text: one.text };
      const [head = '', data = ''] = one.image_url.split(',');
      return { type: 'image', data, mimeType: head.slice(5).split(';')[0] };
    }),
  };
}

function sendEvents(response: ServerResponse, events: { type: string; [key: string]: unknown }[]) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of events) {
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  response.end();
}

function sendAnthropic(response: ServerResponse, body: Body, reply: Reply, count: number) {
  const usage = { input_tokens: 10, output_tokens: 10 };
  const message = {
    id: `msg_${count}`,
    type: 'message',
    role: 'assistant',
    model: body.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage,
  };
  const isCall = 'call' in reply;
  const block = isCall
    ? { type: 'tool_use', id: `toolu_${count}`, name: reply.call.name, input: {} }
    : { type: 'text', text: '' };
  const delta = isCall
    ? { type: 'input_json_delta', partial_json: JSON.stringify(reply.call.input) }
    : { type: 'text_delta', text: reply.text };
  const stop_reason = isCall ? 'tool_use' : 'end_turn';
  if (!body.stream) {
    const content = [isCall ? { ...block, input: reply.call.input } : { type: 'text', ...reply }];
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ...message, content, stop_reason }));
    return;
  }
  sendEvents(response, [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage },
    { type: 'message_stop' },
  ]);
}

function sendOpenAI(response: ServerResponse, _: Body, reply: Reply, count: number) {
  const id = `resp_${count}`;
  const item =
    'call' in reply
      ? {
          type: 'function_call',
          id: `fc_${count}`,
          call_id: `call_${count}`,
          name: reply.call.name,
          ...(reply.call.namespace ? { namespace: reply.call.namespace } : {}),
          arguments: JSON.stringify(reply.call.input),
          status: 'completed',
        }
      : {
          type: 'message',
          id: `m_${count}`,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: reply.text, annotations: [] }],
        };
  const usage = {
    input_tokens: 10,
    output_tokens: 10,
    total_tokens: 20,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens_details: { reasoning_tokens: 0 },
  };
  const done = { id, object: 'response', status: 'completed', output: [item], usage };
  sendEvents(response, [
    { type: 'response.created', response: { ...done, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: done },
  ]);
}
