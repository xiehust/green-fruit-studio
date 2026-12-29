import { type BatchStep, type SandAi, startSandAi } from '../test/support/sand-ai.ts';

/** 假的 Sand.ai 用的端口，和它的 studio 隔开几个。首页的测试另有一个 studio。 */
const portOf = (studio = Number(process.env.E2E_PORT || 4199)) => studio + 5;
export const SAND_AI_KEY = 'sk-sand-e2e-only-7f3a';

export async function startE2eSandAi(): Promise<SandAi> {
  return startSandAi({ key: SAND_AI_KEY, port: portOf(), control: true });
}

/** 动作里有这几个字的批次，从现在起停在这一步。每条测试用自己的字，同时运行也互不影响。 */
export async function setStep(words: string, step: BatchStep | 'broken', studio?: number) {
  const response = await fetch(`http://127.0.0.1:${portOf(studio)}/control/step`, {
    method: 'POST',
    body: JSON.stringify({ words, step }),
  });
  if (!response.ok) throw new Error('假的 Sand.ai 没有收到');
}
