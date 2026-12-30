import type { ToolResult } from '../../apps/api/src/agent/service.ts';

/** 工具的一次回答，分成测试里要看的几样。 */
export interface Said<T> {
  isError: boolean;
  /** 程序写的说明。 */
  text: string;
  /** 来自作品的内容。 */
  data: T;
  /** 一共多少字，图不算。 */
  length: number;
  image: Buffer | null;
}

export function readResult<T>({ isError, content }: ToolResult): Said<T> {
  const [first, second] = content.flatMap((one) => (one.type === 'text' ? [one] : []));
  const image = content.find((one) => one.type === 'image');
  return {
    isError,
    text: first?.text ?? '',
    data: second ? JSON.parse(second.text.slice(second.text.indexOf('\n') + 1)) : null,
    length: (first?.text.length ?? 0) + (second?.text.length ?? 0),
    image: image ? Buffer.from(image.data, 'base64') : null,
  };
}
