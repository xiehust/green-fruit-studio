import type { MusicMakes } from '@green-fruit/shared';

const FOLDER: Record<MusicMakes, string> = { song: 'deploy/yue2', score: 'deploy/music' };

/** 自己的音乐机器怎样开。对歌词、分人声也是唱歌的那一台做。 */
export function HowToStart({ makes }: { makes: MusicMakes }) {
  return (
    <>
      开机：在仓库的 <code>{FOLDER[makes]}</code> 里运行 <code>./up.sh</code>，再开着{' '}
      <code>./tunnel.sh</code>。用完运行 <code>./down.sh</code>，不然一直计费。
    </>
  );
}
