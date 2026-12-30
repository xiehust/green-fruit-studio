import { radians } from './math.ts';
import type { Solid } from './vocabulary.ts';

/** 一步能踩上多高的地方，再高的就是墙。 */
const STEP = 0.6;

/** 这个地方脚下多高：地面，或者能踩上去的盒子、台阶和坡。from 是现在多高，太高的踩不上去。 */
export function groundAt(solids: readonly Solid[], x: number, z: number, from: number): number {
  let best = 0;
  for (const solid of solids) {
    if (!solid.floor) continue;
    const top = topOf(solid, x, z);
    if (top !== null && top <= from + STEP && top > best) best = top;
  }
  return best;
}

function topOf({ shape, at, to, width, turn }: Solid, x: number, z: number): number | null {
  const [dx, dz] = [x - at[0], z - at[2]];
  if (shape === 'slope') {
    const [ax, az] = [to[0] - at[0], to[2] - at[2]];
    const run = Math.hypot(ax, az);
    if (run < 0.01) return null;
    const along = (dx * ax + dz * az) / run;
    const across = (dx * -az + dz * ax) / run;
    if (along < 0 || along > run || Math.abs(across) > width / 2) return null;
    return at[1] + ((to[1] - at[1]) * along) / run;
  }
  if (shape !== 'box') return null;
  const angle = radians(turn);
  const localX = dx * Math.cos(angle) - dz * Math.sin(angle);
  const localZ = dx * Math.sin(angle) + dz * Math.cos(angle);
  if (Math.abs(localX) > to[0] / 2 || Math.abs(localZ) > to[2] / 2) return null;
  return at[1] + to[1];
}
