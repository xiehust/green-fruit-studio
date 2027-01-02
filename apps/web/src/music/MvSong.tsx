import type { MusicStudio } from '@green-fruit/shared';
import { ArrowRight, CircleCheck, Music, TriangleAlert, Undo2 } from 'lucide-react';
import { api } from '../api.ts';
import { cutPath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { clock } from '../preview/words.ts';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';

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
    // 换回刚才那一首，切点原样回来，不用问。
    if (now && mv.shots > 0 && musicId !== mv.previousMusicId) {
      const isSure = await confirm({
        title: `换成“${name}”？`,
        body: `已经照“${now.name}”切了 ${mv.shots} 个镜头。${
          musics.find(({ id }) => id === musicId)?.timing === null
            ? '这一首还没有对过歌词，现在换，切点只能按长短挪，会差好几秒。先对好歌词再换最准；先换了也行，对好之后再照歌词重新挪一次。'
            : '换过去之后，切点会照歌词挪到新歌上，词不一样的按长短挪，所以要再看一遍。'
        }镜头和拍好的视频都留着，在画面里唱的要重拍。没有自己挪过切点之前，换回来和原来一模一样。`,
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
export function MvSong({
  studio,
  onUse,
  onChanged,
}: {
  studio: MusicStudio;
  onUse: (musicId: string, name: string) => Promise<boolean>;
  onChanged: () => Promise<void>;
}) {
  const { run, busy, problem } = useAction();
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
  const previous = studio.musics.find(({ id }) => id === mv.previousMusicId);
  const realign = (musicId: string) =>
    run('重新挪', async () => {
      try {
        await api('POST', `/api/episodes/${mv.episodeId}/song`, {
          body: { musicId, saveId: crypto.randomUUID(), replaces: musicId, realigns: true },
        });
        notify('切点照歌词重新挪过了');
      } finally {
        await onChanged();
      }
    });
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
      {previous && (
        <Notice tone="info">
          <p>
            刚从“{previous.name}”换过来，{mv.shots} 个镜头的切点跟着挪过了，
            {mv.canRealign
              ? timing
                ? '不过那时还没有对过歌词，只按长短挪的。现在对好了，可以照每句歌词重新挪一次。'
                : '不过还没有对过歌词，只按长短挪的。对好之后，这里能照每句歌词重新挪一次。'
              : '再看一遍。'}
          </p>
          <div className="actions">
            {mv.canRealign && timing && (
              <Button
                size="small"
                variant="primary"
                disabled={busy}
                onClick={() => void realign(song.id)}
              >
                照歌词重新挪
              </Button>
            )}
            <Button
              size="small"
              icon={Undo2}
              disabled={busy}
              onClick={() => void run('换回去', () => onUse(previous.id, previous.name))}
            >
              换回“{previous.name}”
            </Button>
          </div>
        </Notice>
      )}
      <Problem text={problem} />
      {!timing && (
        <p className="muted">
          还不知道哪里在唱什么，所以还不能照着切镜头。在下面“这部作品的音乐”里打开它，写上歌词，点“对歌词，分出人声”。音乐机器没有开时，先把它打开。
        </p>
      )}
    </Panel>
  );
}
