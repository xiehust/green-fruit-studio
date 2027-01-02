import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32 } from 'node:zlib';
import { makeRecording } from './recordings.ts';

/*
 * 假的音乐机器，照 deploy/yue2 和 deploy/music 的 server.py 写：没有密钥，一次只做一件，不认识的字段不收，同步返回。歌词
 * 里写着下面这几个词的，就遇到那种情况。
 */

/** 一份没有压缩的 zip，和 Python 的 zipfile 写出来的一样。 */
export function packZip(files: Record<string, Buffer | string>): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const content = Buffer.from(value as string);
    const title = Buffer.from(name);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt32LE(crc32(content), 10);
    common.writeUInt32LE(content.length, 14);
    common.writeUInt32LE(content.length, 18);
    common.writeUInt16LE(title.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, title, content]);
    const entry = Buffer.alloc(20);
    entry.writeUInt16LE(20, 0);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(
      Buffer.concat([
        ...[Buffer.from('PK\x01\x02', 'latin1'), entry.subarray(0, 2), common],
        ...[tail, title],
      ]),
    );
    parts.push(local);
    offset += local.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(directory.length, 4);
  end.writeUInt16LE(directory.length, 6);
  end.writeUInt32LE(listed.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...parts, listed, Buffer.from('PK\x05\x06', 'latin1'), end]);
}

const sung = (line: string) => line.match(/[\u4e00-\u9fff]|[A-Za-z']+/g) ?? [];

/** 照歌词平均分开的时间，和真的 listening.json 一个样子。“含糊”那一句唱得不清楚，“生僻”两个字听成别的。 */
export function listeningOf(lyrics: string, seconds: number) {
  let section = '';
  const wanted: { section: string; text: string; characters: string[] }[] = [];
  for (const line of lyrics.split('\n').map((one) => one.trim())) {
    const tag = /^\[(.*)\]$/.exec(line)?.[1];
    if (tag) section = tag;
    else if (sung(line).length > 0) wanted.push({ section, text: line, characters: sung(line) });
  }
  const all = wanted.flatMap(({ characters }) => characters);
  const [from, step] = [seconds * 0.1, (seconds * 0.8) / Math.max(1, all.length)];
  const round = (value: number) => Math.round(value * 1000) / 1000;
  let index = 0;
  const lines = wanted.map(({ characters, ...line }) => {
    const times = characters.map((text) => {
      index += 1;
      return { text, start: round(from + (index - 1) * step), end: round(from + index * step) };
    });
    return {
      ...line,
      ...{ start: times[0]?.start ?? 0, end: times.at(-1)?.end ?? 0 },
      clear: line.text.includes('含糊') ? 0.2 : 0.8,
      characters: times,
    };
  });
  const rare = all.join('').indexOf('生僻');
  return {
    ...{ version: 1, seconds, bpm: 120 },
    beats: Array.from({ length: Math.floor(seconds * 2) }, (_, beat) => beat / 2),
    downbeats: Array.from({ length: Math.floor(seconds / 2) }, (_, bar) => bar * 2),
    heard: all.join(''),
    differences: rare < 0 ? [] : [{ kind: 'different', at: rare, wanted: '生僻', heard: '升起' }],
    lines,
  };
}

type Override = (response: ServerResponse) => { status: number; body: object } | null;
/** 收到的一次请求：哪个接口，内容是什么。 */
export interface MusicAsked {
  path: string;
  body: Record<string, unknown>;
}

/** 歌多长。短一些，测试才快；短得太多，成片里看不出来。 */
const SONG_SECONDS = 6;

/** kind 是哪个服务。port 写明时，关了再开还是同一个地址。 */
export async function startMusicMachine(
  kind: 'yue2' | 'stable-audio',
  { port: wanted = 0 }: { port?: number } = {},
) {
  const asked: MusicAsked[] = [];
  const overrides: Override[] = [];
  const state = {
    /** 以前打包的服务：不认识 fit 和 listen，也没有 /v1/listen。 */
    isOld: false,
    /** 新的服务，但是没有装对歌词要的东西。 */
    listens: true,
    /** 做一首要多久。 */
    runMs: 0,
    /** 机器上报的名字。 */
    model: kind === 'yue2' ? 'YuE2-3B' : 'medium',
    /** 代替交回来的 listening.json。 */
    listening: null as string | null,
    isGone: false,
    /** 交回来的歌。换成别的时，listening 也要一起换。 */
    song: await makeRecording({ format: 'flac', seconds: SONG_SECONDS }),
    /** 分出来的人声。不写就和歌一样。 */
    vocals: null as Buffer | null,
  };
  const allowed: Record<string, string[]> =
    kind === 'yue2'
      ? {
          '/v1/songs': ['style', 'lyrics', 'seed', 'cot', 'abc', 'fit', 'listen'],
          '/v1/listen': ['audio', 'lyrics', 'stems'],
        }
      : { '/v1/music': ['prompt', 'seconds', 'seed', 'count', 'steps'] };
  let last: Promise<unknown> = Promise.resolve();

  async function make(path: string, body: Record<string, unknown>) {
    await new Promise((resolve) => setTimeout(resolve, state.runMs));
    if (path === '/v1/music') {
      return makeRecording({ format: 'wav', seconds: Number(body.seconds) });
    }
    const lyrics = String(body.lyrics);
    const listening = state.listening ?? JSON.stringify(listeningOf(lyrics, SONG_SECONDS));
    if (path === '/v1/listen') {
      return packZip({
        'listening.json': listening,
        'vocals.flac': state.vocals ?? state.song,
        'accompaniment.flac': state.song,
      });
    }
    const failed = lyrics.includes('对不成');
    const result = {
      ...{ seconds: SONG_SECONDS, cut_short: lyrics.includes('没唱完') },
      ...(body.listen && failed ? { listening_problem: 'listening failed: no memory' } : {}),
    };
    return packZip({
      ...{ 'song.flac': state.song, 'result.json': JSON.stringify(result), 'score.abc': 'X:1' },
      ...(body.listen && !failed ? { 'listening.json': listening } : {}),
    });
  }

  const server = createServer((request, response) => {
    response.on('error', () => {});
    void answer(request, response).catch(() => response.destroy());
  });
  async function answer(request: IncomingMessage, response: ServerResponse) {
    if (state.isGone) return void request.socket.destroy();
    const send = (status: number, body: object | Buffer) => {
      const isFile = Buffer.isBuffer(body);
      const type = isFile
        ? kind === 'yue2'
          ? 'application/zip'
          : 'audio/wav'
        : 'application/json';
      const content = isFile ? body : Buffer.from(JSON.stringify(body));
      response.writeHead(status, { 'content-type': type, 'content-length': content.length });
      response.end(content);
    };
    const path = request.url ?? '';
    if (request.headers.origin) return send(403, { error: 'only for this machine' });
    if (request.method === 'GET' && path === '/health') {
      const isNew = kind === 'yue2' && !state.isOld;
      return send(200, { model: state.model, ...(isNew ? { listens: state.listens } : {}) });
    }
    const known = allowed[path];
    if (request.method !== 'POST' || !known || (state.isOld && path === '/v1/listen')) {
      return send(404, { error: 'there is nothing here' });
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    const names = state.isOld ? known.filter((name) => !['fit', 'listen'].includes(name)) : known;
    const unknown = Object.keys(body).find((name) => !names.includes(name));
    if (unknown) return send(400, { error: `unknown: ${unknown} secret-in-message` });
    asked.push({ path, body });
    const [override] = overrides.splice(0, 1);
    if (override) {
      const reply = override(response);
      return reply ? send(reply.status, reply.body) : undefined;
    }
    const turn = last.then(() => make(path, body));
    last = turn.catch(() => {});
    send(200, await turn);
  }

  const listen = async (port: number) => {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  };
  await listen(wanted);
  const { port } = server.address() as AddressInfo;
  const close = async () => {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  };
  return {
    url: `http://127.0.0.1:${port}`,
    asked,
    state,
    /** 接下来一次改用别的回答。 */
    next: (override: Override) => overrides.push(override),
    turnOff: close,
    reconnect: () => listen(port),
    stop: async () => {
      if (server.listening) await close();
    },
  };
}
export type MusicMachine = Awaited<ReturnType<typeof startMusicMachine>>;
