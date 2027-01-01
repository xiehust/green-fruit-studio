import { type SpeakerVoice, type VoiceStep, voiceStepOf } from '@green-fruit/shared';
import type { Tone } from '../ui/Badge.tsx';

/*
 * 定音色的各处说法。主人只要知道“选音色、听一下、定下来”；定下来的那一段在成片页和说明里叫标准音，只在解释的时候提一次。
 */

/** 一个人到哪一步了，设定页这一块和角色页用同一句。 */
export const STEP_WORDS: Record<VoiceStep, string> = {
  pick: '待选音色',
  audition: '选了音色，还没有样本',
  make: '选了音色，还没有样本',
  listen: '做好了，等你听',
  ready: '音色已定',
  remake: '换过音色，要重做',
};

/** 角色卡右上角的那个按钮：声音到底能不能用了。用不到标准音的人不催。 */
export function describeChip(
  voiceId: string | null,
  speaker: SpeakerVoice | undefined,
): { text: string; tone: Tone | undefined } {
  if (speaker?.approved) {
    return voiceStepOf(speaker) === 'remake' && speaker.shots > 0
      ? { text: '换过音色', tone: 'warn' }
      : { text: '音色已定', tone: 'ok' };
  }
  if (speaker && speaker.shots > 0) return { text: '待选音色', tone: 'warn' };
  return { text: voiceId ? '音色已选' : '没选音色', tone: undefined };
}

/** 列出几个人，太多时只写前几个。 */
export const listNames = (names: readonly string[], shown = 12): string =>
  `${names.slice(0, shown).join('、')}${names.length > shown ? ` 等 ${names.length} 个人` : ''}`;
