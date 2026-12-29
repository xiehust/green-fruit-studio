// 用完即弃：假的模型服务，只监听本机。不调用任何模型，按顺序回预先写好的工具调用，用来驱动真的
// claude 和 codex，看它们怎么执行、怎么问人。收到的请求存下来，用来核对给模型看了什么。
// 用法：node fake-models.mjs <端口> <存请求的目录>；要回的步骤写在 <目录>/steps.json
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const [port, dir] = process.argv.slice(2);
mkdirSync(dir, { recursive: true });
let n = 0;
const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
};
function anthropic(body, res, step) {
  const usage = { input_tokens: 10, output_tokens: 10 };
  const message = { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
  const block = step.tool
    ? { start: { type: 'tool_use', id: `toolu_${n}`, name: step.tool, input: {} }, delta: { type: 'input_json_delta', partial_json: JSON.stringify(step.input) } }
    : { start: { type: 'text', text: '' }, delta: { type: 'text_delta', text: step.text } };
  const stop_reason = step.tool ? 'tool_use' : 'end_turn';
  if (!body.stream) {
    const content = step.tool ? [{ ...block.start, input: step.input }] : [{ type: 'text', text: step.text }];
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ ...message, content, stop_reason }));
  }
  sse(res, [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: block.start },
    { type: 'content_block_delta', index: 0, delta: block.delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage },
    { type: 'message_stop' },
  ]);
}
function openai(body, res, step) {
  const id = `resp_${n}`;
  const item = step.tool
    ? { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name: step.tool, arguments: JSON.stringify(step.input), status: 'completed', ...(step.namespace ? { namespace: step.namespace } : {}) }
    : { type: 'message', id: `m_${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: step.text, annotations: [] }] };
  const usage = { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
  sse(res, [
    { type: 'response.created', response: { id, object: 'response', status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, object: 'response', status: 'completed', output: [item], usage } },
  ]);
}
createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c)).on('end', () => {
    if (req.method !== 'POST') return res.end(JSON.stringify({ object: 'list', data: [], models: [] }));
    const body = raw ? JSON.parse(raw) : {};
    if (req.url.includes('count_tokens')) return res.end('{"input_tokens":10}');
    n += 1;
    writeFileSync(`${dir}/${String(n).padStart(2, '0')}.json`, JSON.stringify({ url: req.url, body }, null, 1));
    // 起标题之类的旁支请求没有工具，不算进步骤。
    const steps = JSON.parse(readFileSync(`${dir}/steps.json`, 'utf8'));
    const main = (body.tools ?? []).length > 0;
    const list = body.messages ?? body.input ?? [];
    const done = Array.isArray(list) ? JSON.stringify(list).split(/"type":"(?:tool_result|function_call_output)"/).length - 1 : 0;
    const step = (main && steps[done]) || { text: '完成' };
    (req.url.includes('/responses') ? openai : anthropic)(body, res, step);
  });
}).listen(Number(port), '127.0.0.1');
