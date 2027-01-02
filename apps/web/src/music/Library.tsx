import {
  ACTIVE_STATUSES,
  describeDoubts,
  type LibraryMusic,
  type LineTime,
  MUSIC_FORMATS,
  MUSIC_LIMITS,
} from '@green-fruit/shared';
import { AudioLines, Check, ChevronDown, Music, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { finalPath, UPLOAD_ID } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { TextArea } from '../ui/Field.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { ignoreNotFound, useAction } from '../useAction.ts';
import { findSung, Lyrics } from './Lyrics.tsx';
import { Making, type UseSong } from './Pieces.tsx';
import { SongPlayer, type SongPlayerHandle } from './SongPlayer.tsx';
import { MUSIC_MAX_MB, UploadMusic } from './UploadMusic.tsx';

/** 这部作品的音乐：选用的和上传的。成片页能选的就是这些。 */
export function Library({
  workId,
  musics,
  onUse,
  cannotListen,
  onChanged,
}: {
  workId: string;
  musics: readonly LibraryMusic[];
  /** MV 才有：就用这一首拍。 */
  onUse: UseSong;
  /** 现在不能对歌词的原因，能的时候为 null。 */
  cannotListen: string | null;
  onChanged: () => Promise<void>;
}) {
  return (
    <Panel
      title="这部作品的音乐"
      note={onUse ? '选用过的和上传的，换歌在这里选' : '成片页能用的就是这些'}
      aria-label="这部作品的音乐"
      className="music-library"
    >
      {musics.length === 0 ? (
        <EmptyState icon={Music}>还没有。从候选里选一首，或者上传现成的。</EmptyState>
      ) : (
        <ul className="pieces">
          {musics.map((music) => (
            <Item key={music.id} {...{ music, onUse, cannotListen, onChanged }} />
          ))}
        </ul>
      )}
      <div id={UPLOAD_ID} tabIndex={-1}>
        <UploadMusic workId={workId} done="已经上传" onUploaded={onChanged} />
      </div>
      <p className="hint">
        {MUSIC_FORMATS}，最长 {MUSIC_LIMITS.maxMs / 60_000} 分钟，不超过 {MUSIC_MAX_MB} MB。
        <strong className="plain">只能用你有权使用的音乐。</strong>
      </p>
    </Panel>
  );
}

function Item({
  music,
  onUse,
  cannotListen,
  onChanged,
}: {
  music: LibraryMusic;
  onUse: UseSong;
  cannotListen: string | null;
  onChanged: () => Promise<void>;
}) {
  const { id, name, mediaId, durationMs, lyrics, timing, parts, partsJob, usedBy, jobId } = music;
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const player = useRef<SongPlayerHandle>(null);
  const [sungIndex, setSungIndex] = useState(-1);
  /** 没收到回答再点时用同一个，不会多做一次。词改过、或者做成了就换新的。 */
  const attempt = useRef({ id: crypto.randomUUID(), lyrics: '' });
  // 刚选来拍、还没有对过歌词的，自己打开：下一步就是写歌词。主人开过、收过的照他的。
  const [toggled, setOpen] = useState<boolean | null>(null);
  const isOpen = toggled ?? (onUse !== null && usedBy.length > 0 && timing === null);
  const [draft, setDraft] = useState<string | null>(null);
  useUnsaved(draft !== null && draft.trim() !== '' && draft !== lyrics);
  /** 在 studio 里出的配乐没有歌词；上传的不知道是不是歌，所以由主人决定要不要对。 */
  const isScore = jobId !== null && lyrics === null;
  const isBusy = partsJob !== null && ACTIVE_STATUSES.includes(partsJob.status);

  async function remove() {
    const isSure = await confirm({
      title: `删掉“${name}”？`,
      body: jobId
        ? '成片页不能再选它。候选里还在，可以再选一次。'
        : '这部作品的别的集也不能再用它，要用得重新上传。',
      confirm: '删掉',
      danger: true,
    });
    if (!isSure) return;
    await run('删掉', async () => {
      try {
        await api('DELETE', `/api/musics/${id}`).catch(ignoreNotFound);
      } finally {
        await onChanged();
      }
    });
  }
  /** 改一句几时唱，返回没有改成的原因。再来一次是一样的，所以没收到回答时再点就行。 */
  const retime = async (time: LineTime): Promise<string> => {
    try {
      await api('PATCH', `/api/musics/${id}/lines`, { body: time });
      return '';
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      const what = error.uncertain ? '不确定有没有改好，请再试一次' : '没有改';
      return `${what}：${error.message}`;
    } finally {
      await onChanged();
    }
  };
  const listen = () =>
    run('开始对歌词', async () => {
      const words = draft ?? lyrics ?? '';
      if (attempt.current.lyrics !== words) {
        attempt.current = { id: crypto.randomUUID(), lyrics: words };
      }
      try {
        await api('POST', `/api/musics/${id}/parts`, {
          body: { requestId: attempt.current.id, ...(draft === null ? {} : { lyrics: draft }) },
        });
        attempt.current = { id: crypto.randomUUID(), lyrics: words };
        setDraft(null);
      } finally {
        // 没收到回答的，再读一次多半就看得到正在对；同一段正在对时，服务器也不会再收。
        await onChanged();
      }
    });
  return (
    <li className="piece">
      <div className="piece-head">
        <strong className="cut" title={name}>
          {name}
        </strong>
        {timing && <Badge>{describeDoubts(timing)}</Badge>}
        {parts && <Badge icon={AudioLines}>分好了人声</Badge>}
        {onUse && usedBy.length > 0 && (
          <Badge tone="ok" icon={Check}>
            正用它拍
          </Badge>
        )}
        {!onUse &&
          usedBy.map((episode) => (
            <Link key={episode.id} to={finalPath(episode.id)}>
              第 {episode.number} 集在用
            </Link>
          ))}
        <div className="piece-actions">
          {onUse && usedBy.length === 0 && !isScore && (
            <Button
              size="small"
              icon={Check}
              disabled={busy}
              onClick={() => void run('换歌', () => onUse(id, name))}
            >
              用这首拍
            </Button>
          )}
          <IconButton
            icon={Trash2}
            label={`删掉“${name}”`}
            size="small"
            disabled={busy}
            onClick={() => void remove()}
          />
        </div>
      </div>
      <SongPlayer
        ref={player}
        label={name}
        onTime={(ms) => setSungIndex(findSung(timing, ms))}
        {...{ mediaId, durationMs }}
      />
      {partsJob && (
        <Making
          job={partsJob}
          unit="次"
          busy={busy}
          onCancel={() =>
            void run('取消', async () => {
              try {
                await api('POST', `/api/jobs/${partsJob.id}/cancel`);
              } finally {
                await onChanged();
              }
            })
          }
        />
      )}
      {(timing || parts || !isScore) && (
        <Button
          unlocked
          size="small"
          variant="quiet"
          icon={ChevronDown}
          className="piece-more"
          aria-expanded={isOpen}
          onClick={() => setOpen(!isOpen)}
        >
          {isOpen ? '收起' : timing ? '歌词和人声' : '这是一首歌？'}
        </Button>
      )}
      {isOpen && (
        <div className="song-details">
          {timing && (
            <Lyrics
              timing={timing}
              sungIndex={sungIndex}
              onPlay={(ms) => player.current?.playFrom(ms)}
              onRetime={retime}
            />
          )}
          {parts && (
            <div className="song-parts">
              <span>人声</span>
              <SongPlayer
                mediaId={parts.vocalsId}
                label={`${name}的人声`}
                durationMs={durationMs}
              />
              <span>伴奏</span>
              <SongPlayer
                mediaId={parts.accompanimentId}
                label={`${name}的伴奏`}
                durationMs={durationMs}
              />
            </div>
          )}
          {!isBusy && !parts && (
            <p className="hint">
              拍 MV 时要照着人声对口型、照着歌词切镜头，所以要先对好。只当配乐用的，不用做这一步。
            </p>
          )}
          {!isBusy && (lyrics === null || draft !== null) && (
            <TextArea
              label="歌词"
              rows={8}
              value={draft ?? ''}
              placeholder={'[主歌]\n一行写一句，照唱的写'}
              hint="照唱出来的写，唱了两遍的也写两遍，时间才对得上。"
              onChange={setDraft}
            />
          )}
          {!isBusy && (
            <div className="actions">
              <Button
                size="small"
                icon={AudioLines}
                disabled={busy || cannotListen !== null || (lyrics === null && !draft?.trim())}
                onClick={() => void listen()}
              >
                {parts ? '再对一次' : timing ? '分出人声和伴奏' : '对歌词，分出人声'}
              </Button>
              {lyrics !== null && draft === null && (
                <Button size="small" variant="quiet" onClick={() => setDraft(lyrics)}>
                  改歌词
                </Button>
              )}
              {draft !== null && lyrics !== null && (
                <Button size="small" variant="quiet" onClick={() => setDraft(null)}>
                  不改了
                </Button>
              )}
              {cannotListen && <span className="muted">{cannotListen}</span>}
            </div>
          )}
        </div>
      )}
      <Problem text={problem} />
    </li>
  );
}
