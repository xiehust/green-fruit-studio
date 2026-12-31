import { stageTrack } from '@green-fruit/previz';
import type { AspectRatio, StagePerson, StageShot } from '@green-fruit/shared';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Problem } from '../Problems.tsx';
import { Stills } from './stills.ts';

const Context = createContext<Stills | null>(null);

/** 里面的站位图都用同一个线程画。 */
export function StillsProvider({ children }: { children: ReactNode }) {
  const [stills, setStills] = useState<Stills | null>(null);
  const [problem, setProblem] = useState('');
  useLayoutEffect(() => {
    const own = new Stills(setProblem);
    setStills(own);
    return () => own.close();
  }, []);
  return (
    <Context value={stills}>
      <Problem text={problem} />
      {children}
    </Context>
  );
}

/** 一个镜头的站位图：灰底，小人站着开场的样子。 */
export function Still({
  people,
  shot,
  aspectRatio,
  label,
  isLarge = false,
}: {
  people: readonly StagePerson[];
  shot: StageShot;
  aspectRatio: AspectRatio;
  /** 旁边已经写了时是空的。 */
  label: string;
  isLarge?: boolean;
}) {
  const stills = useContext(Context);
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef({ people, shot });
  useLayoutEffect(() => {
    now.current = { people, shot };
  });
  // 别的镜头改了，这一张不用重画。
  const content = JSON.stringify([people, shot, aspectRatio]);
  useEffect(() => {
    const element = canvas.current;
    if (!stills || !element || !content) return;
    stills.draw(element, {
      track: () => stageTrack(now.current.people, now.current.shot, aspectRatio),
      long: isLarge ? 1008 : 336,
      isFirst: isLarge,
    });
    return () => stills.forget(element);
  }, [stills, content, aspectRatio, isLarge]);
  return (
    <canvas
      ref={canvas}
      className="stand-still"
      data-ratio={aspectRatio}
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
    />
  );
}
