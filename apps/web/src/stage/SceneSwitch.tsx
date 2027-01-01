import { ChevronLeft, ChevronRight, CircleCheck } from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { stagePath } from '../links.ts';
import { usePlace } from '../shell/place.tsx';
import { classes } from '../ui/classes.ts';
import { lookOfStage } from './scenes.ts';

/** 舞台页最上面：这一集的每一场，摆没摆、选了几张开场图，点一下就换过去。只有一场的不显示。 */
export function SceneSwitch({ sceneId }: { sceneId: string }) {
  const { progress } = usePlace();
  const scenes = progress?.scenes ?? [];
  const index = scenes.findIndex((one) => one.sceneId === sceneId);
  const list = useRef<HTMLOListElement>(null);
  const isShown = index >= 0 && scenes.length > 1;
  // 场多的时候，现在这一场要看得到。只左右动，不带着页面上下滚。
  useEffect(() => {
    const box = list.current;
    const item = isShown && box?.children[index];
    if (!box || !(item instanceof HTMLElement)) return;
    box.scrollLeft = item.offsetLeft - (box.clientWidth - item.offsetWidth) / 2;
  }, [isShown, index]);
  if (!isShown) return null;

  /** 左右键在各场之间走，回车打开。 */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const links = [...(list.current?.querySelectorAll('a') ?? [])];
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (by === 0 || at < 0) return;
    event.preventDefault();
    links[at + by]?.focus();
  };
  const go = (by: -1 | 1) => {
    const to = scenes[index + by];
    const [Icon, text] = by < 0 ? [ChevronLeft, '上一场'] : [ChevronRight, '下一场'];
    return to ? (
      <Link
        to={stagePath(to.sceneId)}
        className="button icon-only quiet small"
        aria-label={`${text}：第 ${to.number} 场`}
        title={text}
      >
        <Icon size={16} aria-hidden />
      </Link>
    ) : (
      <span className="button icon-only quiet small stand-scene-end" aria-hidden>
        <Icon size={16} />
      </span>
    );
  };
  return (
    <nav className="stand-scenes" aria-label="这一集的各场">
      {go(-1)}
      <ol ref={list} onKeyDown={onKeyDown}>
        {scenes.map((one) => {
          const { text, isDone } = lookOfStage(one);
          // 几场常常在同一个地点，带上时间才分得清。
          const where = [one.place, one.time].filter(Boolean).join(' · ');
          return (
            <li key={one.sceneId}>
              <Link
                to={stagePath(one.sceneId)}
                className={classes('stand-scene', one.sceneId === sceneId && 'current')}
                aria-current={one.sceneId === sceneId ? 'page' : undefined}
                title={`第 ${one.number} 场 · ${where}`}
              >
                <span className="cut">
                  <strong>第 {one.number} 场</strong> {where}
                </span>
                <span className={classes('stand-scene-look', isDone && 'done')}>
                  {isDone && <CircleCheck size={12} aria-hidden />}
                  {text}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
      {go(1)}
    </nav>
  );
}
