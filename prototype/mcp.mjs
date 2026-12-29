// 小试：最小的本机 MCP 服务，经 Unix socket 问 studio。GFS_SOCKET、GFS_PICTURE 只在小试里用。
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
const ask = () => new Promise((done) => {
  const req = request({ socketPath: process.env.GFS_SOCKET, path: '/' }, (res) => { let t = ''; res.on('data', (c) => (t += c)).on('end', () => done(`studio 回答：${t}`)); });
  req.on('error', (e) => done(`连不上 studio：${e.code}`)).end();
});
const tool = (name, description, readOnlyHint) => ({ name, description, inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false } });
const tools = [tool('studio_status', '看 studio 的状态', true), tool('studio_look', '看候选的画面', true), tool('studio_start', '在后台启动 studio', false), tool('studio_request', '提交一个等主人批准的请求', false)];
const text = (t) => ({ content: [{ type: 'text', text: t }] });
createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  let result = {};
  if (method === 'initialize') result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'green-fruit', version: '0.0.1' } };
  if (method === 'tools/list') result = { tools };
  // detached 会另开一个会话，agent 退出时不会一起被杀。
  if (params?.name === 'studio_start') spawn('/bin/sh', [process.env.GFS_DAEMON, 'x'], { detached: true, stdio: 'ignore' }).unref();
  if (method === 'tools/call') result = params.name === 'studio_look'
    ? { content: [{ type: 'image', mimeType: 'image/png', data: readFileSync(process.env.GFS_PICTURE).toString('base64') }] }
    : text(`${params.name}：${await ask()}`);
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
});
