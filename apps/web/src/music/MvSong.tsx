import type { MusicStudio } from '@green-fruit/shared';
import { ArrowRight, CircleCheck, Music, TriangleAlert } from 'lucide-react';
import { api } from '../api.ts';
import { cutPath } from '../links.ts';
import { clock } from '../preview/words.ts';
import { Badge } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Panel } from '../ui/Panel.tsx';
import { notify } from '../ui/Toast.tsx';

/** 这支 MV 现在用的是哪一首。 */
export const songOf = ({ musics }: Pick<MusicStudio, 'musics'>) =>
  musics.find(({ usedBy }) => usedBy.length > 0);

/** 选这支 MV 的歌，或者换一首。切过镜头的先问，因为切点会跟着挪。 */
export function useMvSong({ mv, musics }: MusicStudio, onChanged: () => Promise<void>) {
  const confirm = useConfirm();
  const now = songOf({ musics });
  /** 返回有没有换成。 */
  return async (musicId: string, name: string): Promise<boolean> => {
    if (!mv) return false;
    if (now && mv.shots > 0) {
      const isSure = await confirm({
        title: `换成“${name}”？`,
        body: `已经照“${now.name}”切了 ${mv.shots} 个镜头。换过去之后，切点会照歌词挪到新歌上，词不一样的按长短挪，所以要再看一遍。镜头和拍好的视频都留着。`,
        confirm: '换歌',
      });
      if (!isSure) return false;
    }
    try {
      await api('POST', `/api/episodes/${mv.episodeId}/song`, {
        body: { musicId, saveId: crypto.randomUUID(), replaces: now?.id ?? null },
      });
      notify(`这支 MV 用“${name}”`);
    } finally {
      await onChanged();
    }
    return true;
  };
}

/** MV 的“歌”这一步最上面：选了哪首，还差什么，下一步去哪里。 */
export function MvSong({ studio }: { studio: MusicStudio }) {
  const { mv } = studio;
  if (!mv) return null;
  const song = songOf(studio);
  if (!song) {
    return (
      <Panel title="这支 MV 的歌" aria-label="这支 MV 的歌" className="mv-song">
        <p className="muted">
          <Music size={15} aria-hidden />
          还没有选。出几首听听，或者上传现成的，再选一首。整支 MV 就照着它，从头放到尾。
        </p>
      </Panel>
    );
  }
  const { timing } = song;
  return (
    <Panel
      title="这支 MV 的歌"
      aria-label="这支 MV 的歌"
      className="mv-song"
      actions={
        timing && (
          <ButtonLink
            to={cutPath(mv.episodeId)}
            variant="primary"
            icon={ArrowRight}
            className="icon-end"
          >
            {mv.shots > 0 ? '去看切点' : '去照歌切'}
          </ButtonLink>
        )
      }
    >
      <p>
        <strong>{song.name}</strong>
        <span className="muted">
          {clock(song.durationMs)}
          {timing?.bpm && `，${Math.round(timing.bpm)} BPM`}
          {timing && `，${timing.lines.length} 句`}
        </span>
        {timing ? (
          <Badge tone="ok" icon={CircleCheck}>
            每句的时间对好了
          </Badge>
        ) : (
          <Badge tone="warn" icon={TriangleAlert}>
            还没有对歌词
          </Badge>
        )}
      </p>
      {!timing && (
        <p className="muted">
          还不知道哪里在唱什么，所以还不能照着切镜头。在下面“这部作品的音乐”里打开它，写上歌词，点“对歌词，分出人声”。音乐机器没有开时，先把它打开。
        </p>
      )}
    </Panel>
  );
}
