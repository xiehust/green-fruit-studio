import type { ToolResult, ToolSpec } from '@green-fruit/api/agent';
import { AGENT_DATA_MAX_LENGTH, describeInput, formatAgentData } from '@green-fruit/shared';
import { z } from 'zod';
import { messageOf, Problem } from '../problem.ts';
import { type ChapterIndex, indexChapters, pickSample } from './chapters.ts';
import { checkNotes } from './notes.ts';
import { NOTES_MAX_BYTES, NOVEL_MAX_BYTES, type OwnerFile, readOwnerFile } from './owner-file.ts';

/**
 * 读小说、核对笔记和剧本的工具，由 gfs mcp 自己做，不经过正在运行的 studio：它由 agent 启动，在 Mac 上读“文稿”“下载”用
 * 的是主人已经给终端的权限，后台的网页服务多半没有；几十 MB 的小说也不占网页服务唯一的线程。都只读，不写文件。
 */
interface Tool<Input extends z.ZodObject> {
  name: string;
  title: string;
  description: string;
  input: Input;
  run: (input: z.output<Input>, installed: string) => Promise<{ text: string; data?: unknown }>;
}
const tool = <Input extends z.ZodObject>(one: Tool<Input>) => one as unknown as Tool<z.ZodObject>;

const novelPath = z.string().min(1).describe('小说文件的完整路径，只能是 .txt 或 .md');
const line = z.int().positive();

export const NOVEL_TOOLS = [
  tool({
    name: 'list_chapters',
    title: '看小说的章节目录',
    description:
      '主人给了小说文件时先用它。认出分卷和每一章，给出行号和字数、编号接不上的地方，和建议抽哪几章看。只填 first、last 时，算出那几章一共多少字。',
    input: z.strictObject({
      path: novelPath,
      first: z.int().nonnegative().default(0).describe('从目录里的第几项列起'),
      last: z.int().nonnegative().optional().describe('列到第几项，不填就是最后'),
    }),
    run: async ({ path, first, last }, installed) => {
      const { index, encoding, damaged } = await openNovel(path, installed);
      const { chapters, kind, notes, volumes } = index;
      const part = chapters.filter(({ n }) => n >= first && n <= (last ?? n));
      if (part.length === 0) {
        throw new Problem(`目录一共 ${chapters.at(-1)?.n} 项，没有第 ${first} 到 ${last} 项`);
      }
      const rows = part.map(
        ({ n, title, from, to, characters }) =>
          `${n}｜${title || `第 ${n} 段`}｜${from}–${to} 行｜${characters} 字`,
      );
      const shown = fit(rows);
      const next = part[shown.length]?.n ?? null;
      const total = part.reduce((sum, { characters }) => sum + characters, 0);
      const isWhole = part.length === chapters.length;
      const count = chapters.filter(({ n }) => n > 0).length;
      const what =
        kind === 'cut'
          ? `没有认出章节标题，按大约 3000 字一段切成 ${count} 段，只是方便分批读`
          : `一共 ${count} 章`;
      const read = `全部读完要 ${readsOf(total)} 次 read_chapters`;
      return {
        text: [
          isWhole
            ? `${what}，${total} 字，${read}。`
            : `这 ${part.length} 项 ${total} 字，${read}。`,
          damaged > 0 ? `有 ${damaged} 个字解不开，写成了“�”。` : '',
          next === null ? '' : `没有列完，接着列用 first: ${next}；不用都列，知道要看哪几章就行。`,
        ].join(''),
        data: {
          chapters: shown,
          next,
          ...(first === 0
            ? {
                encoding,
                volumes: fit(
                  volumes.map((one) => `${one.title}｜${one.first}–${one.last}`),
                  1500,
                ),
                numbering: notes,
                sample: pickSample(chapters),
              }
            : {}),
        },
      };
    },
  }),

  tool({
    name: 'read_chapters',
    title: '读小说原文',
    description:
      '读小说的一章或者连着的几章，每行前面是行号。填 first、last（目录里的第几项），或者填行号 from、to。没有读完时，照回答里的 next 接着读。',
    input: z.strictObject({
      path: novelPath,
      first: z.int().nonnegative().optional(),
      last: z.int().nonnegative().optional().describe('不填就是只读 first 这一章'),
      from: line.optional(),
      to: line.optional(),
      skip: z.int().nonnegative().default(0).describe('只在 next 里有时照抄'),
    }),
    run: async ({ path, first, last, from, to, skip }, installed) => {
      const { index } = await openNovel(path, installed);
      const range = rangeOf(index, { first, last, from, to });
      const { text, next } = readLines(index.lines, { ...range, skip });
      const at = index.chapters.findLast((one) => one.from <= (next?.from ?? range.to));
      return {
        text: next
          ? `还没有读完，正读到目录里的第 ${at?.n} 项。接着用 next 里的几项再读。`
          : `读完了 ${range.from}–${range.to} 行。`,
        data: { text, next },
      };
    },
  }),

  tool({
    name: 'check_notes',
    title: '核对读书笔记',
    description:
      '写完笔记之后核对：选定的范围有没有漏读，摘的原话和原文对不对得上。笔记里每章的标题要写“1203–1310 行”，摘的原话写成一行“原话：1234 行“……””。',
    input: z.strictObject({
      path: novelPath,
      notes: z.array(z.string().min(1)).min(1).max(50).describe('笔记文件的完整路径，可以几个'),
      first: z.int().nonnegative().optional().describe('要核对的范围，和 read_chapters 一样填'),
      last: z.int().nonnegative().optional(),
      from: line.optional(),
      to: line.optional(),
    }),
    run: async ({ path, notes, ...wanted }, installed) => {
      const { index } = await openNovel(path, installed);
      const files: OwnerFile[] = [];
      for (const one of notes) {
        files.push(await readOwnerFile(one, { installed, maxBytes: NOTES_MAX_BYTES }));
      }
      const range = rangeOf(index, wanted);
      const texts = files.map(({ text }) => text);
      const { missing, quotes, wrongQuotes, unchecked } = checkNotes(index, texts, range);
      const isGood = missing.length + wrongQuotes.length + unchecked.length === 0;
      return {
        text: isGood
          ? `${range.from}–${range.to} 行都有笔记，${quotes > 0 ? `${quotes} 处原话都对得上` : '没有摘原话'}。`
          : `${missing.length} 章没有写全，${quotes} 处原话里有 ${wrongQuotes.length} 处对不上${unchecked.length > 0 ? `，还有 ${unchecked.length} 行原话前面没有写行号，没有核对，要写成“1234 行“……””` : ''}。补读、改好之后再核对一次。`,
        ...(isGood
          ? {}
          : {
              data: {
                missing: fit(missing, 2500),
                wrongQuotes: fit(wrongQuotes, 2500),
                unchecked: fit(unchecked, 1200),
              },
            }),
      };
    },
  }),

  tool({
    name: 'check_script',
    title: '核对一集剧本',
    description:
      '把写好的一集剧本文件照 studio 的规则真的拆一遍：几场、谁说了几句、大约多少秒，和认不准的地方。每写完、改完一集都用，不会存进 studio。',
    input: z.strictObject({
      path: z.string().min(1).describe('剧本文件的完整路径，.txt 或 .md，一个文件一集'),
    }),
    run: async ({ path }, installed) => {
      const { text } = await readOwnerFile(path, { installed, maxBytes: NOTES_MAX_BYTES });
      // 拆剧本的程序加载要一会儿，读小说时用不到。
      const { checkScript } = await import('./script-check.ts');
      const { problems, ...script } = await checkScript(text);
      const { scenes, seconds, spokenSeconds } = script;
      return {
        text: [
          `${scenes.length} 场，大约 ${seconds} 秒，其中说话 ${spokenSeconds} 秒，按偏慢的语速算，配音多半会短一些。`,
          problems.length > 0
            ? `有 ${problems.length} 处认不准，改到没有为止。`
            : '没有认不准的地方。',
          '对一遍每场的地点和说话的人，是不是你要的。',
        ].join(''),
        data: { ...script, scenes: fit(scenes, 3500), problems: fit(problems, 2500) },
      };
    },
  }),
];

interface Novel extends OwnerFile {
  index: ChapterIndex;
}
/** 只留最近的一本。分批读时不用每次都从头认一遍。 */
let latest: Novel | undefined;

async function openNovel(path: string, installed: string): Promise<Novel> {
  const file = await readOwnerFile(path, { installed, maxBytes: NOVEL_MAX_BYTES, cached: latest });
  latest = 'index' in file ? file : { ...file, index: indexChapters(file.text) };
  return latest;
}

interface Wanted {
  first?: number | undefined;
  last?: number | undefined;
  from?: number | undefined;
  to?: number | undefined;
}
/** 要读哪几行。 */
function rangeOf({ chapters, lines }: ChapterIndex, { first, last, from, to }: Wanted) {
  if (from !== undefined) {
    const end = Math.min(to ?? lines.length, lines.length);
    if (from > end) throw new Problem(`一共 ${lines.length} 行，没有第 ${from} 到 ${end} 行`);
    return { from, to: end };
  }
  if (first === undefined) throw new Problem('要填 first（目录里的第几项），或者 from（行号）');
  const [start, end] = [first, last ?? first].map((n) => chapters.find((one) => one.n === n));
  if (!start || !end || end.from < start.from) {
    const [head, tail] = [chapters[0]?.n, chapters.at(-1)?.n];
    throw new Problem(`目录是第 ${head} 到 ${tail} 项，没有第 ${first} 到 ${last ?? first} 项`);
  }
  return { from: start.from, to: end.to };
}

/** 一次最多给这么多字。整本只有一行的，一行也要分几次。 */
function readLines(
  lines: readonly string[],
  { from, to, skip }: { from: number; to: number; skip: number },
) {
  const parts: string[] = [];
  let left = AGENT_DATA_MAX_LENGTH;
  for (let at = from; at <= to; at += 1) {
    const start = at === from ? skip : 0;
    const text = (lines[at - 1] ?? '').slice(start);
    if (text.trim() === '') continue;
    const room = left - 10;
    if (text.length > room) {
      if (parts.length > 0) return { text: parts.join('\n'), next: { from: at, to } };
      // 不把一个占两位的字切成两半。
      const piece = text.slice(0, room).replace(/[\ud800-\udbff]$/, '');
      const next = { from: at, to, skip: start + piece.length };
      return { text: `${at} ${piece}`, next };
    }
    parts.push(`${at} ${text.trim()}`);
    left -= text.trim().length + 10;
  }
  return { text: parts.join('\n'), next: null };
}

/** 每一行还有行号，所以少算一点。 */
const readsOf = (characters: number) => Math.ceil(characters / (AGENT_DATA_MAX_LENGTH * 0.85));

/** 从头放，放得下多少就多少，至少放一个。 */
function fit<T>(items: readonly T[], max = AGENT_DATA_MAX_LENGTH - 2000): T[] {
  let length = 0;
  const end = items.findIndex((item, index) => {
    length += JSON.stringify(item).length + 1;
    return index > 0 && length > max;
  });
  return items.slice(0, end === -1 ? items.length : end);
}

/** 给 agent 看的说明。写进 novel-tools.jsonl，列清单时不用加载这里。 */
export const describeNovelTools = (): ToolSpec[] =>
  NOVEL_TOOLS.map(({ name, title, description, input }) => ({
    name,
    title,
    description,
    inputSchema: { ...describeInput(input), type: 'object' },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }));

/** installed 是安装目录，里面的不读。 */
export async function runNovelTool(
  name: string,
  input: unknown,
  installed: string,
): Promise<ToolResult> {
  const say = (text: string, isError: boolean, data?: unknown): ToolResult => ({
    isError,
    content: [
      { type: 'text', text },
      ...(data === undefined ? [] : [{ type: 'text' as const, text: formatAgentData(data) }]),
    ],
  });
  const found = NOVEL_TOOLS.find((one) => one.name === name);
  if (!found) return say(`没有 ${name} 这个工具`, true);
  const parsed = found.input.safeParse(input ?? {});
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      ({ path, message }) => `${path.join('.')}：${message}`,
    );
    return say(`没有做。${problems.join('；')}`, true);
  }
  try {
    const { text, data } = await found.run(parsed.data, installed);
    return say(text, false, data);
  } catch (error) {
    if (!(error instanceof Problem)) console.error(`${name} 出错了`, error);
    return say(error instanceof Problem ? messageOf(error) : '读的时候出错了，告诉主人', true);
  }
}
