import { parseArgs } from 'node:util';
import sherpa from 'sherpa-onnx-node';
import { readSamples } from './audio-video.ts';
import { EAR_MODELS } from './ear-models.ts';
import type { Heard, HeardWord, ListenRequest } from './ears.ts';

/*
 * 听写和量相似度，在单独的进程里做，由 ears.ts 启动：模型占的内存做完就还回去，里面的程序库出错退出时也不会带走后台。
 * 结果写到标准输出，一行 JSON。
 */

const RATE = 16_000;
/** 比这短的量不准是谁。 */
const VOICE_MIN_MS = 800;
const THREADS = 2;

const { values } = parseArgs({ options: { models: { type: 'string' }, ask: { type: 'string' } } });
const { path, reference, spans } = JSON.parse(values.ask ?? '') as ListenRequest;
const model = (name: keyof typeof EAR_MODELS) => `${values.models}/${EAR_MODELS[name]}`;

const samples = await readSamples(path, RATE);
const heard: Heard = { words: transcribe(), alike: await compare() };
process.stdout.write(`${JSON.stringify(heard)}\n`);

function transcribe(): HeardWord[] {
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      ...{ numThreads: THREADS, provider: 'cpu', tokens: model('tokens') },
      zipformerCtc: { model: model('words') },
    },
  });
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: RATE, samples });
  recognizer.decode(stream);
  const { text, tokens, timestamps } = recognizer.getResult(stream);
  return timeWords(text, tokens, timestamps);
}

/**
 * 每个字几时说。这个模型的一个字可能拆成几截，每一截写成几个占位的符号，一个符号是 UTF-8 的一个字节，▁ 是字的开头，不
 * 算在里面。
 */
function timeWords(
  text: string,
  tokens: readonly string[],
  timestamps: readonly number[],
): HeardWord[] {
  const times = tokens.flatMap((token, index) =>
    [...token.replaceAll('▁', '')].map(() => (timestamps[index] ?? 0) * 1000),
  );
  let at = 0;
  return [...text].flatMap((char) => {
    if (/\s/.test(char)) return [];
    const atMs = Math.round(times[at] ?? times.at(-1) ?? 0);
    at += Buffer.byteLength(char);
    return [{ text: char, atMs }];
  });
}

async function compare(): Promise<number | null> {
  const indexOf = (ms: number) => Math.round((ms * RATE) / 1000);
  const own = spans.map(({ startMs, endMs }) => samples.slice(indexOf(startMs), indexOf(endMs)));
  const length = own.reduce((sum, part) => sum + part.length, 0);
  if (length < indexOf(VOICE_MIN_MS)) return null;
  const joined = new Float32Array(length);
  let at = 0;
  for (const part of own) {
    joined.set(part, at);
    at += part.length;
  }
  const extractor = new sherpa.SpeakerEmbeddingExtractor({
    ...{ model: model('voice'), numThreads: THREADS, provider: 'cpu' },
  });
  const describe = (part: Float32Array) => {
    const stream = extractor.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples: part });
    return extractor.compute(stream, false);
  };
  const [a, b] = [describe(joined), describe(await readSamples(reference, RATE))];
  const dot = (x: Float32Array, y: Float32Array) =>
    x.reduce((sum, value, index) => sum + value * (y[index] ?? 0), 0);
  const alike = dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
  return Number.isFinite(alike) ? Math.round(alike * 1000) / 1000 : null;
}
