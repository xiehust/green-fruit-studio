/** 可以直接给人看的问题：写明是什么、该怎么办。其余的错误都当成程序的毛病，会带上细节。 */
export class Problem extends Error {}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
