import { useEffect, useRef } from 'react';

/**
 * 整个页面同时只有一处出声：后点开的响，先前的停下。全部播放器都归这里管，不要在别处另外去停。
 *
 * - 浏览器自己的 `<audio>` 和 `<video>`（没有静音的）不用写什么，开始放时会自动接住。
 * - 一点就要算数、可是要等一会儿才出声的，例如候选要先下载，或者声音不是从它们出来的，例如整集预演，
 *   用 useOneSound 或 takeSound 先占住，并在它的 `<audio>`、`<video>` 上写 MANAGED，免得又算成另一处。
 */
export interface Sound {
  stop: () => void;
}

/** 正在出声，或者马上要出声的那一处。 */
let current: Sound | null = null;

export function takeSound(own: Sound) {
  if (current === own) return;
  const before = current;
  current = own;
  before?.stop();
}
export function releaseSound(own: Sound) {
  if (current === own) current = null;
}

/** 播放的事由外面管的 `<audio>`、`<video>` 带上它。 */
export const MANAGED = { 'data-sound': 'managed' } as const;

const natives = new WeakMap<HTMLMediaElement, Sound>();
/** 打开页面时调用一次。 */
export function watchSounds() {
  const own = (element: HTMLMediaElement): Sound => {
    const known = natives.get(element) ?? { stop: () => element.pause() };
    natives.set(element, known);
    return known;
  };
  const isNative = (target: EventTarget | null): target is HTMLMediaElement =>
    target instanceof HTMLMediaElement && target.dataset.sound !== MANAGED['data-sound'];
  const onSound = ({ target }: Event) => {
    if (isNative(target) && !target.muted && !target.paused) takeSound(own(target));
  };
  // 这些事件不会往外传，要在传下去的途中接住。
  document.addEventListener('play', onSound, true);
  // 静音放着的，又打开了声音。
  document.addEventListener('volumechange', onSound, true);
  document.addEventListener(
    'pause',
    ({ target }) => {
      if (isNative(target)) releaseSound(own(target));
    },
    true,
  );
}

/** isOn 是正在放，或者点了播放、还在等下载。 */
export function useOneSound(isOn: boolean, stop: () => void) {
  const latest = useRef(stop);
  useEffect(() => {
    latest.current = stop;
  });
  useEffect(() => {
    if (!isOn) return;
    const own = { stop: () => latest.current() };
    takeSound(own);
    return () => releaseSound(own);
  }, [isOn]);
}
