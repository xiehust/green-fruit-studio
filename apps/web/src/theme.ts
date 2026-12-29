import { useSyncExternalStore } from 'react';

export type Theme = 'dark' | 'light';

/** 打开页面时由 public/theme.js 按同一个名字读取。 */
const KEY = 'theme';
const root = document.documentElement;
const listeners = new Set<() => void>();

const current = (): Theme => (root.dataset.theme === 'light' ? 'light' : 'dark');

function apply(theme: Theme) {
  root.dataset.theme = theme;
  for (const listener of listeners) listener();
}

// 开着几个页面时一起换。
window.addEventListener('storage', ({ key, newValue }) => {
  if (key === KEY) apply(newValue === 'light' ? 'light' : 'dark');
});

function setTheme(theme: Theme) {
  apply(theme);
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // 浏览器不让保存时，只在这个页面里有效。
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 现在用的颜色，以及切换的方法。默认深色，选过的记在浏览器里。 */
export function useTheme() {
  return { theme: useSyncExternalStore(subscribe, current), setTheme };
}
