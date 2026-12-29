import type { Voice } from '@green-fruit/shared';

/**
 * 可选的音色。目前没有供应商账号，全部是模拟的。
 * 接入真实音色时换掉这份列表即可：角色只记录编号，编号不在列表里的，界面会提示重新选择。
 */
export const VOICES: readonly Voice[] = [
  { id: 'simulated:young-woman-bright', name: '青年女声·明亮', description: '清脆、有活力' },
  { id: 'simulated:young-woman-calm', name: '青年女声·沉静', description: '平稳、克制' },
  { id: 'simulated:young-man-warm', name: '青年男声·温和', description: '自然、亲切' },
  { id: 'simulated:young-man-cool', name: '青年男声·冷峻', description: '低沉、简短有力' },
  { id: 'simulated:middle-woman', name: '中年女声', description: '成熟、稳重' },
  { id: 'simulated:middle-man', name: '中年男声', description: '厚实、有威严' },
  { id: 'simulated:elder', name: '老年声', description: '缓慢、略带沙哑' },
  { id: 'simulated:child', name: '童声', description: '稚嫩、轻快' },
].map((voice) => ({ ...voice, simulated: true }));

export const findVoice = (id: string | null): Voice | undefined =>
  VOICES.find((voice) => voice.id === id);
