import type { Readable } from 'node:stream';
import {
  type ActivityChange,
  AGENT_DATA_MAX_LENGTH,
  AGENT_QUOTE_MAX_LENGTH,
  type AgentTarget,
  type ContactSheet,
  textSchema,
  toStorable,
  type Viewing,
} from '@green-fruit/shared';
import { z } from 'zod';
import type { Call } from '../call.ts';
import type { UndoDraft } from '../undo.ts';
import type { StagedAnswer } from './scripts.ts';

export { AGENT_DATA_MAX_LENGTH as DATA_MAX_LENGTH };

/** 一步写了什么，记进活动记录。 */
export interface Activity {
  workId: string | null;
  episodeId?: string | null;
  /** 给主人看的一句话，例如“确认了剧本，建好第 1 集：3 场、12 个镜头”。 */
  summary: string;
  target?: AgentTarget;
  changes?: ActivityChange[];
  /** 不写就是不能改回去。 */
  undo?: UndoDraft[];
  /** 这一步还动了别的作品，每一部各记一条，不能改回去。 */
  others?: Pick<Activity, 'workId' | 'summary' | 'target'>[];
}

export interface ToolAnswer {
  /** 程序写的说明，最后一句写下一步能做什么。 */
  text: string;
  /** 来自作品的内容，和说明分开放。 */
  data?: unknown;
  image?: Pick<ContactSheet, 'contentType' | 'base64'>;
}

/** 跟在候选拼图的说明后面：数行数、数格子会数错，看写着的才不会把两张说反。 */
export const TAGGED = '是哪一张，以每一格上面写着的为准，不要自己数。';

/** 插件从主人电脑上读来的一个文件，和这一步一起交上来，见 door.ts。 */
export interface GivenFile {
  name: string;
  /** 内容的校验值，用来认出是不是同一个。 */
  sha256: string;
  content: Readable;
}

export interface ToolContext {
  call: Call;
  /** 没有交文件时是 null。 */
  file: GivenFile | null;
  /** 这一步的编号。没收到回答又来一次时是同一个。 */
  activityId: string;
  /** 主人的原话，没有填就是空的。只有一部分改动要拍板时，由工具自己检查。 */
  quote: string;
  /** 分几次交的内容先放在这里，每一次连接各有一份。 */
  staged: { current: StagedAnswer | null };
  readViewing: () => Viewing | null;
  /** 主人最近把哪几步改回去了，还没有告诉过它的也在里面。 */
  recentlyUndone: () => Promise<string[]>;
}

interface Shared<Input extends z.ZodObject> {
  name: string;
  /** 给人看的短名字。 */
  title: string;
  /** 写给模型看：什么时候用，要先有什么。 */
  description: string;
  input: Input;
  /** 这几个参数给模型看的格式，比实际收的更细。收的时候不严格，免得一个小错就要整份重写。 */
  shown?: Record<string, object>;
}
interface ReadTool<Input extends z.ZodObject> extends Shared<Input> {
  kind: 'read';
  run: (context: ToolContext, input: z.output<Input>) => Promise<ToolAnswer>;
}
interface WriteTool<Input extends z.ZodObject> extends Shared<Input> {
  kind: 'write';
  /** 要主人拍板的事，没有写主人的原话就不做。 */
  needsQuote?: boolean;
  /** 会不会换掉已经有的内容，如实告诉连接的那一头。 */
  destructive?: boolean;
  /** 返回 null 表示这一次没有改任何东西，不用记。 */
  run: (
    context: ToolContext,
    input: z.output<Input>,
  ) => Promise<ToolAnswer & { activity: Activity | null }>;
}
export type Tool = ReadTool<z.ZodObject> | WriteTool<z.ZodObject>;

export const readTool = <Input extends z.ZodObject>(tool: Omit<ReadTool<Input>, 'kind'>): Tool =>
  ({ ...tool, kind: 'read' }) as unknown as Tool;
export const writeTool = <Input extends z.ZodObject>(tool: Omit<WriteTool<Input>, 'kind'>): Tool =>
  ({ ...tool, kind: 'write' }) as unknown as Tool;

const quoteText = textSchema().refine(
  // 不写成 max：每个工具都多写一遍，太占地方。说明里已经写了只抄一两句。
  ({ length }) => length <= AGENT_QUOTE_MAX_LENGTH,
  `主人的原话最多 ${AGENT_QUOTE_MAX_LENGTH} 个字，只抄最要紧的一两句`,
);
const REQUIRED_QUOTE = '主人的原话，逐字抄一两句，不要编。没有明确说过就先去问，不要调用';
const OPTIONAL_QUOTE = '逐字抄主人的话；没说过就不填';

/** 实际收的参数。会改东西的都多一个“主人的原话”。 */
export function inputOf(tool: Tool): z.ZodObject {
  if (tool.kind === 'read') return tool.input;
  return tool.input.extend({
    owner_words: tool.needsQuote
      ? quoteText
          .regex(/[\p{L}\p{N}]/u, '这件事要主人拍板。先问主人，再把他的原话填进 owner_words')
          .describe(REQUIRED_QUOTE)
      : quoteText.default('').describe(OPTIONAL_QUOTE),
  });
}

/** 列表一次放得下多少就放多少，next 是下一次从第几个开始，没有了就是 null。from 从 1 开始。 */
export function pageOf<T>(
  items: readonly T[],
  from: number,
  max = AGENT_DATA_MAX_LENGTH,
): { items: T[]; next: number | null } {
  const page: T[] = [];
  let length = 0;
  for (const item of items.slice(from - 1)) {
    length += JSON.stringify(item).length + 1;
    // 一个就超过的也要放进去，不然永远读不完。
    if (page.length > 0 && length > max) break;
    page.push(item);
  }
  const next = from + page.length;
  return { items: page, next: next <= items.length ? next : null };
}

export const fromSchema = z
  .int()
  .positive()
  .default(1)
  // 不填就是从头读，不用写出来。
  .meta({ description: '接着读填上次回答的 next', default: undefined });

/** 太长的截断，只给人看。数据库存不了的字去掉。 */
export const cut = (value: string, max: number): string => {
  const text = toStorable(value);
  const characters = [...text];
  return characters.length > max ? `${characters.slice(0, max).join('')}……` : text;
};

const CHANGE_MAX_LENGTH = 1000;
/** 改了哪几个字段，记下来给主人看。没有变的不记。 */
export function describeChanges(
  labels: Record<string, string>,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): ActivityChange[] {
  return Object.entries(labels).flatMap(([field, label]) => {
    const [old, now] = [before?.[field], after[field]].map(toText);
    if (now === undefined || old === now) return [];
    if (!before && now === '') return [];
    return [{ label, before: before ? (old ?? '') : null, after: now }];
  });
}
function toText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const text = Array.isArray(value) ? value.join('、') : value === null ? '' : String(value);
  return cut(text, CHANGE_MAX_LENGTH);
}
