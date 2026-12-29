import { useEffect, useState, useSyncExternalStore } from 'react';
import { useOneSound } from '../one-sound.ts';
import { SyncPlayer } from './sync-player.ts';

/** 这一页用一个播放器，换镜头时也是它。离开时停下。 */
export function useSyncPlayer(): SyncPlayer {
  const [player] = useState(() => new SyncPlayer());
  useEffect(() => () => player.pause(), [player]);
  const { playing, waiting } = usePlayerState(player);
  useOneSound(playing || waiting, player.pause);
  return player;
}

export const usePlayerState = (player: SyncPlayer) =>
  useSyncExternalStore(player.subscribe, player.getState);
