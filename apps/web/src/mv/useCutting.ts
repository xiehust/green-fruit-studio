import {
  type CutShot,
  type CutShotInput,
  type NewShotContent,
  removedFrom,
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

/** 改成哪一版，和改的时候页面上看到的是哪一版。 */
interface Change {
  shots: CutShotInput[];
  seen: SongCut;
  isUndo: boolean;
}
interface Attempt {
  body: {
    shots: CutShotInput[];
    removes: { id: string; seen: string }[];
    saveId: string;
    version: number;
    musicId: string;
  };
  isUndo: boolean;
}

const toInput = ({ shots }: SongCut): CutShotInput[] =>
  shots.map(({ id, startMs, singerId, locationId }) => ({ id, startMs, singerId, locationId }));

/** 连着按方向键时，停下来这么久才存一次。 */
const NUDGE_MS = 450;

/**
 * 改切点：先在页面上改好，再把整版发给服务器，一次发一版，途中又改了的接着发。没收到回答的，用同一个编号再发，不会做两次。
 *
 * 发的时候带着改之前看到的那一版的版本号，不带现在最新的：改到一半、确认框开着的时候，别处加了镜头，服务器要认得出来，不能
 * 照旧的整版把它盖掉。撤销只撤这个页面里做的，别处改过之后就不能再撤。
 */
export function useCutting(latest: SongCut, accept: (cut: SongCut) => void) {
  const url = `/api/episodes/${latest.episodeId}/song-cut`;
  /** 还没有存好的整版，和它是照哪一版改的。null 是和服务器上的一样。 */
  const [draft, setDraft] = useState<Pick<Change, 'shots' | 'seen'> | null>(null);
  const [problem, setProblem] = useState('');
  const [unsure, setUnsure] = useState<Attempt | null>(null);
  const [isSaving, setSaving] = useState(false);
  /** 能撤销的几步：改之前是什么样，和改完那一刻是什么样。 */
  const [undone, setUndone] = useState<{ before: SongCutSaved['before']; after: SongCut }[]>([]);
  /** 等着发的。 */
  const waiting = useRef<Change | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sending = useRef(false);
  /** 自己从哪一版存成了哪一版。看到不在里面的版本，就是别处改过。 */
  const own = useRef(new Map<number, number>());
  const started = useRef(latest.version);
  useEffect(() => {
    const isOwn = [...own.current.values()].includes(latest.version);
    if (isOwn || latest.version === started.current) return;
    started.current = latest.version;
    own.current = new Map();
    setUndone([]);
  }, [latest.version]);
  /** 自己最近存出来的那一版。 */
  const stored = useRef<SongCut | null>(null);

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
        if (!one?.seen.song) return null;
        let { version } = one.seen;
        let base = one.seen;
        // 改的时候前一次还没有存好的，接在自己存出来的那一版后面。
        for (let to = own.current.get(version); to !== undefined; to = own.current.get(version)) {
          version = to;
          if (stored.current) base = stored.current;
        }
        return {
          isUndo: one.isUndo,
          body: {
            ...{ shots: one.shots, removes: removedFrom(base.shots, one.shots) },
            ...{ saveId: crypto.randomUUID(), version, musicId: one.seen.song.musicId },
          },
        };
      };
      try {
        for (let attempt = retried ?? next(); attempt; attempt = next()) {
          const { isUndo, body } = attempt;
          try {
            const { before, ...saved } = await api<SongCutSaved>('POST', url, { body });
            own.current.set(body.version, saved.version);
            stored.current = saved;
            if (!isUndo) setUndone((now) => [...now, { before, after: saved }]);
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
            if (error.latest) accept(error.latest as SongCut);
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
  const isPending = isSaving || draft !== null || unsure !== null;
  // 关掉或者刷新时，没有存上的就没有了，由浏览器先问。不用 useUnsaved：换选中的镜头也会换地址，那时不该问。
  useEffect(() => {
    if (!isPending) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [isPending]);

  /** 现在页面上的是照哪一版改的。下面的 change 记着它：打开确认框之后别处又改过的，发的还是打开时的版本。 */
  const seen = draft?.seen ?? latest;
  /** 改成这一版。soft 是还会接着改的，例如按着方向键，停下来再存。 */
  const change = (shots: CutShotInput[], { soft = false, isUndo = false } = {}) => {
    setProblem('');
    setDraft({ shots, seen });
    waiting.current = { shots, seen, isUndo };
    clearTimeout(timer.current);
    if (soft) timer.current = setTimeout(() => void run(), NUDGE_MS);
    else void run();
  };

  /** 见过的每一个镜头。撤销放回来的，存好之前先照原来的写。 */
  const known = useRef(new Map<string, CutShot>());
  for (const shot of latest.shots) known.current.set(shot.id, shot);
  const now = draft?.shots ?? toInput(latest);
  const durationMs = latest.song?.durationMs ?? 0;
  const spans = spansOf(
    now.map(({ startMs }) => startMs),
    durationMs,
  );
  const rows = now.map((one, index): CutRow => {
    const saved = known.current.get(one.id);
    return {
      ...one,
      endMs: spans[index]?.endMs ?? durationMs,
      number: saved?.number ?? null,
      size: saved ? saved.size : (one.content?.size ?? null),
      action: saved?.action ?? one.content?.action ?? '',
      videos: saved?.videos ?? 0,
      isBusy: saved?.isBusy ?? false,
    };
  });
  const last = undone.at(-1);
  return {
    rows,
    /** 发给服务器的那一份，在它上面改。 */
    list: now,
    change,
    /** 拖着的时候只在页面上动，放开才存。 */
    preview: (shots: CutShotInput[] | null) => setDraft(shots && { shots, seen }),
    isSaving: isSaving || draft !== null,
    problem,
    unsure: unsure !== null,
    retry: () => unsure && void run(unsure),
    canUndo: last !== undefined && !isSaving && !unsure,
    /** 撤销会去掉的镜头里，改完之后又写过、拍过的那几个，先问。 */
    touched: last
      ? removedFrom(latest.shots, last.before.shots).flatMap(({ id, seen: mark }) => {
          const then = last.after.shots.find((shot) => shot.id === id);
          const shot = known.current.get(id);
          return shot && then?.seen !== mark ? [shot.number] : [];
        })
      : [],
    undo: () => {
      if (!last) return;
      setUndone((all) => all.slice(0, -1));
      change(last.before.shots, { isUndo: true });
    },
  };
}
export type Cutting = ReturnType<typeof useCutting>;
