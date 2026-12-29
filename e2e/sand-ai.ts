import { type BatchStep, type SandAi, startSandAi } from '../test/support/sand-ai.ts';

/** 假的 Sand.ai 用的端口，几套 studio 共用一个，和它们都隔开，见 studios.ts。 */
const port = Number(process.env.E2E_PORT || 4199) + 5;
export const SAND_AI_KEY = 'sk-sand-e2e-only-7f3a';

export async function startE2eSandAi(): Promise<SandAi> {
  return startSandAi({ key: SAND_AI_KEY, port, control: true });
}

/** 动作里有这几个字的批次，从现在起停在这一步。每条测试用自己的字，同时运行也互不影响。 */
export async function setStep(words: string, step: BatchStep | 'broken') {
  const response = await fetch(`http://127.0.0.1:${port}/control/step`, {
    method: 'POST',
    body: JSON.stringify({ words, step }),
  });
  if (!response.ok) throw new Error('假的 Sand.ai 没有收到');
}
