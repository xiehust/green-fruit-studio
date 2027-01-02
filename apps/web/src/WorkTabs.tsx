import { musicPath } from './links.ts';
import { usePlace } from './shell/place.tsx';
import { PageTabs } from './ui/Tabs.tsx';

/** 一部作品自己的几个页面。设定和分镜在顶栏的步骤里。 */
export function WorkTabs({ workId }: { workId: string }) {
  // MV 不分集，歌在顶栏的步骤里。
  const isMv = usePlace().summary?.work.kind === 'mv';
  return (
    <PageTabs
      label="作品内容"
      tabs={[
        ...(isMv ? [] : [{ to: `/works/${workId}/episodes`, label: '集和镜头' }]),
        { to: musicPath(workId), label: isMv ? '歌' : '音乐' },
        { to: `/works/${workId}/jobs`, label: '生成记录' },
        { to: `/works/${workId}`, label: '作品设置' },
      ]}
    />
  );
}
