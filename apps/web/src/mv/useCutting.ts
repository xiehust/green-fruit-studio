import {
  type CutShotInput,
  type NewShotContent,
  type SongCut,
  type SongCutSaved,
  spansOf,
} from '@green-fruit/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';

/** 页面上的一个镜头：存好的，或者刚改、还没有收到回答的。 */
export interface CutRow extends CutShotInput {
  endMs: number;
  /** 刚拆出来的，存好之前没有编号。 */
  number: number | null;
  size: NonNullable<NewShotContent['size']> | null;
  action: string;
  videos: number;
  isBusy: boolean;
}

interface Attempt {
  shots: CutShotInput[];
  saveId: string;
  version: number;
  musicId: string;
  isUndo: boolean;
}

const toInput = ({ shots }: SongCut): CutShotInput[] =>
  shots.map(({ id, startMs, singerId, locationId }) => ({ id, startMs, singerId, locationId }));

/** 连着按方向键时，停下来这么久才存一次。 */
const NUDGE_MS = 450;

/**
 * 改切点：先在页面上改好，再把整版发给服务器，一次发一版，途中又改了的接着发。没收到回答的，用同一个编号再发，不会做两次。
 * 撤销只撤这个页面里做的，别处改过之后就不能再撤。
 */
export function useCutting(latest: SongCut, accept: (cut: SongCut) => void) {
  const url = `/api/episodes/${latest.episodeId}/song-cut`;
  /** 还没有存好的整版。null 是和服务器上的一样。 */
  const [draft, setDraft] = useState<CutShotInput[] | null>(null);
  const [problem, setProblem] = useState('');
  const [unsure, setUnsure] = useState<Attempt | null>(null);
  const [isSaving, setSaving] = useState(false);
  const [undone, setUndone] = useState<SongCutSaved['before'][]>([]);
  /** 等着发的，和它是不是撤销。 */
  const waiting = useRef<{ shots: CutShotInput[]; isUndo: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 服务器上现在的那一版。收到回答和画面更新之间还要接着发，所以不只看 latest。 */
  const known = useRef(latest);
  if (latest.version > known.current.version) known.current = latest;
  const sending = useRef(false);
  /** 自己存出来的那几版。看到别的版本，就是别处改过。 */
  const own = useRef(new Set([latest.version]));
  useEffect(() => {
    if (own.current.has(latest.version)) return;
    own.current = new Set([latest.version]);
    setUndone([]);
  }, [latest.version]);

  /** 一份一份地发，直到没有等着的。retried 是没收到回答、原样再发的那一份。 */
  const run = useCallback(
    async (retried?: Attempt) => {
      if (sending.current) return;
      sending.current = true;
      setSaving(true);
      setUnsure(null);
      const next = (): Attempt | null => {
        const one = waiting.current;
        waiting.current = null;
        const { song, version } = known.current;
        if (!one || !song) return null;
        return { ...one, saveId: crypto.randomUUID(), version, musicId: song.musicId };
      };
      try {
        for (let attempt = retried ?? next(); attempt; attempt = next()) {
          const { isUndo, ...body } = attempt;
          try {
            const { before, ...saved } = await api<SongCutSaved>('POST', url, { body });
            known.current = saved;
            own.current.add(saved.version);
            if (!isUndo) setUndone((now) => [...now, before]);
            accept(saved);
            setProblem('');
          } catch (error) {
            if (!(error instanceof ApiFailure)) throw error;
            if (error.uncertain) {
              setUnsure(attempt);
              setProblem(`不确定有没有存上：${error.message}`);
              return;
            }
            // 别处先改过的，换成最新的；这里没有存上的那一下不再留着，不然看到的和存着的不一样。
            waiting.current = null;
            setProblem(error.message);
            if (error.latest) {
              known.current = error.latest as SongCut;
              accept(error.latest as SongCut);
            }
          }
        }
        setDraft(null);
      } finally {
        sending.current = false;
        setSaving(false);
      }
    },
    [url, accept],
  );
  // 刚挪完就离开这一页的，也要存上。
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (waiting.current) void run();
    },
    [run],
  );

  /** 改成这一版。soft 是还会接着改的，例如按着方向键，停下来再存。 */
  const change = useCallback(
    (shots: CutShotInput[], { soft = false, isUndo = false } = {}) => {
      setProblem('');
      setDraft(shots);
      waiting.current = { shots, isUndo };
      clearTimeout(timer.current);
      if (soft) timer.current = setTimeout(() => void run(), NUDGE_MS);
      else void run();
    },
    [run],
  );

  const now = draft ?? toInput(latest);
  const durationMs = latest.song?.durationMs ?? 0;
  const spans = spansOf(
    now.map(({ startMs }) => startMs),
    durationMs,
  );
  const rows = now.map((one, index): CutRow => {
    const saved = latest.shots.find(({ id }) => id === one.id);
    return {
      ...one,
      endMs: spans[index]?.endMs ?? durationMs,
      number: saved?.number ?? one.content?.number ?? null,
      size: saved ? saved.size : (one.content?.size ?? null),
      action: saved?.action ?? one.content?.action ?? '',
      videos: saved?.videos ?? 0,
      isBusy: saved?.isBusy ?? false,
    };
  });
  return {
    rows,
    /** 发给服务器的那一份，在它上面改。 */
    list: now,
    change,
    /** 拖着的时候只在页面上动，放开才存。 */
    preview: setDraft,
    isSaving: isSaving || draft !== null,
    problem,
    unsure: unsure !== null,
    retry: () => unsure && void run(unsure),
    canUndo: undone.length > 0 && !isSaving && !unsure,
    undo: () => {
      const last = undone.at(-1);
      if (!last) return;
      setUndone((all) => all.slice(0, -1));
      change(last.shots, { isUndo: true });
    },
  };
}
export type Cutting = ReturnType<typeof useCutting>;
