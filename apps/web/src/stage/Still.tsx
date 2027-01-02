import { stageTrack } from '@green-fruit/previz';
import {
  type AspectRatio,
  mediaUrl,
  type StagePerson,
  type StageShot,
  thumbnailUrl,
} from '@green-fruit/shared';
import {
  type CSSProperties,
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
import type { Behind } from './usePictures.ts';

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

/** 一个镜头的站位图：出场的人站着开场的样子，同场没有出场的不画。有空景的，站在空景前面，没有的是灰色的地面。 */
export function Still({
  people,
  shot,
  cast,
  aspectRatio,
  label,
  behind = null,
  isLarge = false,
}: {
  /** 永远给全场的人：机位照着他们算，见 stageTrack。 */
  people: readonly StagePerson[];
  shot: StageShot;
  /** 这个镜头的出场，只画这几个人。 */
  cast: readonly string[];
  aspectRatio: AspectRatio;
  /** 旁边已经写了时是空的。 */
  label: string;
  /** 后面的空景。 */
  behind?: Behind | null;
  isLarge?: boolean;
}) {
  const stills = useContext(Context);
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef({ people, shot, cast });
  useLayoutEffect(() => {
    now.current = { people, shot, cast };
  });
  const isCutout = behind !== null;
  // 别的镜头改了，这一张不用重画。取景框只挪后面的图，也不用。
  const { plate: _, ...own } = shot;
  const content = JSON.stringify([people, own, cast, aspectRatio]);
  useEffect(() => {
    const element = canvas.current;
    if (!stills || !element || !content) return;
    stills.draw(element, {
      track: () => {
        const { people, shot, cast: shows } = now.current;
        return stageTrack(people, shot, aspectRatio, { shows });
      },
      long: isLarge ? (isCutout ? 756 : 1008) : 336,
      ...{ isFirst: isLarge, isCutout },
    });
    return () => stills.forget(element);
  }, [stills, content, aspectRatio, isLarge, isCutout]);
  return (
    <div className="stand-still" data-ratio={aspectRatio}>
      {behind && (
        <img
          alt=""
          src={isLarge ? mediaUrl(behind.mediaId) : thumbnailUrl(behind.mediaId, 640)}
          style={placeOf(behind, aspectRatio)}
        />
      )}
      <canvas
        ref={canvas}
        role={label ? 'img' : undefined}
        aria-label={label || undefined}
        aria-hidden={label ? undefined : true}
      />
    </div>
  );
}

const ASPECTS: Record<AspectRatio, number> = { '16:9': 1344 / 768, '9:16': 768 / 1344 };
/** 把空景放大、挪开，露出来的正好是取景框里的那一块。 */
function placeOf({ crop, ratio }: Behind, aspectRatio: AspectRatio): CSSProperties {
  const tall = ASPECTS[aspectRatio] / ratio;
  return {
    width: `${100 / crop.width}%`,
    left: `${(-crop.x / crop.width) * 100}%`,
    top: `${(-crop.y / crop.width) * tall * 100}%`,
  };
}
