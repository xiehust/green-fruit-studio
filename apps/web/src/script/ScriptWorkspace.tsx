import type { ComponentProps, ReactNode } from 'react';
import { Workspace } from '../shell/Page.tsx';
import { classes } from '../ui/classes.ts';

/** 剧本页的几栏，比镜头页的宽。左边的原文和右边的问题互相定位，所以由同一个页面放。 */
export function ScriptWorkspace({
  side,
  ...rest
}: ComponentProps<typeof Workspace> & { side: ReactNode }) {
  return (
    <div className={classes('workspace script-workspace', !rest.inspector && 'without-inspector')}>
      {side}
      <Workspace {...rest} />
    </div>
  );
}
