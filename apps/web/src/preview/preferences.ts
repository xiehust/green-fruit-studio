import { useSyncExternalStore } from 'react';

interface Preferences {
  /** 0 到 1。 */
  volume: number;
  isMuted: boolean;
  hasCaptions: boolean;
}

const KEY = 'preview';
const DEFAULTS: Preferences = { volume: 1, isMuted: false, hasCaptions: true };
const listeners = new Set<() => void>();

function readSaved(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Preferences>;
    const { volume, isMuted, hasCaptions } = saved;
    return {
      volume: typeof volume === 'number' && volume >= 0 && volume <= 1 ? volume : DEFAULTS.volume,
      isMuted: isMuted === true,
      hasCaptions: hasCaptions !== false,
    };
  } catch {
    // 浏览器不让读，或者内容坏了。
    return DEFAULTS;
  }
}
let current = readSaved();

export function setPreferences(changes: Partial<Preferences>) {
  current = { ...current, ...changes };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // 浏览器不让保存时，只在这个页面里有效。
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** 音量和字幕，几处预演共用，记在浏览器里。 */
export const usePreferences = () => useSyncExternalStore(subscribe, () => current);
