import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import {
  DefaultIntrinsics,
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSHandle,
  shouldInterruptAfterDeadline,
} from 'quickjs-emscripten-core';
import { readScene, type Scene, type ShotSpan, VocabularyError } from './vocabulary.ts';

/*
 * agent 写的代码不可信，在编译成 WASM 的解释器（QuickJS）里跑。那里面没有网络、文件和 Node 的任何东西，只有 kit.ts 给的
 * 那一套词。出来的是一段文字，当作数据从头核对。时间、内存都有上限；外面还套着一个随时能结束的线程，见 thread.ts。
 */

const TIME_MS = 3000;
const MEMORY_BYTES = 64 * 1024 * 1024;
const STACK_BYTES = 512 * 1024;
const OUTPUT_MAX = 8 * 1024 * 1024;

/** 代码写错了、跑不完，或者交出来的不合规矩。message 直接给 agent 看，带着行号。 */
export class CodeError extends Error {}

const FILE = 'previz.js';
const readModule = (name: string) =>
  stripTypeScriptTypes(readFileSync(new URL(name, import.meta.url), 'utf8'));

export async function runCode(
  code: string,
  { duration, shots }: { duration: number; shots: readonly ShotSpan[] },
): Promise<Scene> {
  const quickjs = await newQuickJSWASMModuleFromVariant(
    import('@jitl/quickjs-wasmfile-release-sync'),
  );
  const runtime = quickjs.newRuntime({
    memoryLimitBytes: MEMORY_BYTES,
    maxStackSizeBytes: STACK_BYTES,
    interruptHandler: shouldInterruptAfterDeadline(Date.now() + TIME_MS),
  });
  const files: Record<string, string> = {
    './vocabulary.ts': readModule('./vocabulary.ts'),
    './kit.ts': readModule('./kit.ts'),
  };
  runtime.setModuleLoader(
    (name) => files[name] ?? { error: new Error('这里不能导入别的文件') },
    (_, name) => name,
  );
  // 白模用不到二进制数组。留着的话，上面的内存上限管不到它，一行循环就能占掉几 GB。
  const context = runtime.newContext({ intrinsics: { ...DefaultIntrinsics, TypedArrays: false } });
  const given = JSON.stringify({ duration, shots });
  evaluate(
    context,
    `import { install } from './kit.ts';\nglobalThis.takeScene = install(globalThis, ${given});`,
    'module',
  ).dispose();
  // 取结果用的先拿出来，不留在里面：agent 的代码可能把 JSON 换掉。
  using take = context.getProp(context.global, 'takeScene');
  using json = context.getProp(context.global, 'JSON');
  using stringify = context.getProp(json, 'stringify');
  evaluate(context, 'delete globalThis.takeScene;', 'global').dispose();
  // 用完不收拾：整个线程马上就结束，出错的时候里面也收拾不干净。
  return asCodeProblem(() => {
    evaluate(context, code, 'global').dispose();
    using scene = unwrap(context, context.callFunction(take, context.undefined));
    using text = unwrap(context, context.callFunction(stringify, context.undefined, scene));
    const written = context.getString(text);
    if (written.length > OUTPUT_MAX) throw new CodeError('写出来的内容太多了，请少写一些');
    return readScene(JSON.parse(written), duration);
  });
}

const STRANGE = '代码写得太特别，读不出结果。请写简单一些：不要套很多层，也不要改自带的东西';
/** 从跑 agent 的代码到读出结果，中间出的错都是它的代码引起的，例如括号套了几千层、抛出奇怪的东西。 */
function asCodeProblem<T>(act: () => T): T {
  try {
    return act();
  } catch (error) {
    if (error instanceof CodeError) throw error;
    if (error instanceof VocabularyError) throw new CodeError(error.message);
    throw new CodeError(STRANGE);
  }
}

function evaluate(context: QuickJSContext, code: string, type: 'global' | 'module') {
  return unwrap(context, context.evalCode(code, FILE, { type, strict: true }));
}

function unwrap(
  context: QuickJSContext,
  result: ReturnType<QuickJSContext['evalCode']>,
): QuickJSHandle {
  if (!result.error) return result.value;
  const problem: unknown = context.dump(result.error);
  result.error.dispose();
  throw new CodeError(explain(problem));
}

function explain(problem: unknown): string {
  const given = (typeof problem === 'object' && problem !== null ? problem : {}) as Record<
    string,
    unknown
  >;
  const message = typeof problem === 'string' ? problem : given.message;
  if (typeof message !== 'string' || message.trim() === '') return STRANGE;
  if (message.includes('interrupted')) {
    return `代码跑了 ${TIME_MS / 1000} 秒还没有完，已经停下。看看是不是有停不下来的循环`;
  }
  if (message.includes('out of memory')) return '代码用的内存太多，已经停下。请少建一些东西';
  const line = new RegExp(`${FILE.replace('.', '\\.')}:(\\d+)`).exec(
    String(given.stack ?? ''),
  )?.[1];
  return `${line ? `第 ${line} 行：` : ''}${message.slice(0, 500)}`;
}
