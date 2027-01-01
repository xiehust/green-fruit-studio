import type { EpisodeCanvas, EpisodeProgress } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { buildNodes } from '../src/canvas/board-nodes.ts';
import { layoutCanvas } from '../src/canvas/layout.ts';

/** 每个字符是一个镜头，相同的字符合成一段。返回每个镜头卡片上的白模。 */
function previzOn(segments: string, previzes: EpisodeCanvas['previzes']) {
  const shots = [...segments].map((segmentId, index) => ({
    id: `${index + 1}`,
    number: index + 1,
    segmentId,
    lookIds: [],
    durationMs: 5000,
  }));
  const scenes = [{ id: 'scene', locationId: 'place', shots }];
  const progress = { shots: [], scenes: [] } as unknown as EpisodeProgress;
  const canvas = {
    episode: { id: 'episode', work: { id: 'work' }, scenes },
    references: [],
    script: null,
    progress,
    previzes,
  } as unknown as EpisodeCanvas;
  const shape = { hasScript: false, landscape: false, paneWidth: 1200 };
  const nodes = buildNodes({
    canvas,
    progress,
    layout: layoutCanvas({ scenes, references: [], ...shape }),
    target: null,
    drag: null,
    playingShotId: null,
    quotes: { whole: null, scenes: null, own: {} } as never,
    isLocked: false,
  });
  return nodes.flatMap((node) => (node.type === 'shot' ? [node.data.previz] : []));
}

test('有白模的才有标记；合成一段的每个镜头都知道有，标记只放在第一个上', () => {
  const mismatch = '白模是 10 秒，这一段现在是 9 秒';
  expect(previzOn('abbc', [])).toEqual([null, null, null, null]);
  expect(
    previzOn('abbc', [
      { segmentId: 'a', mismatch: '' },
      { segmentId: 'b', mismatch },
    ]),
  ).toEqual([
    { mismatch: '', isFirst: true },
    { mismatch, isFirst: true },
    { mismatch, isFirst: false },
    null,
  ]);
});
