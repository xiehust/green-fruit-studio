import type { EpisodeCanvas, ShotProgress } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { planMove, stepOver } from '../src/canvas/moving.ts';
import { nextSteps } from '../src/canvas/Overview.tsx';
import { countScene } from '../src/canvas/state.ts';

/** 每个字符是一个镜头，相同的字符合成一段。 */
const row = (segments: string) =>
  [...segments].map((segmentId, index) => ({
    id: `${index + 1}`,
    number: index + 1,
    segmentId: segmentId === '.' ? `own ${index}` : segmentId,
  }));

test('移动之前说清楚移到哪里、有什么影响；没有动、或者移到外面时什么都不做', () => {
  expect(planMove(row('....'), '1', 2)).toMatchObject({
    kind: 'move',
    after: '3',
    question: { title: '把镜头 1 移到镜头 3 后面？' },
  });
  const first = planMove(row('....'), '3', 0);
  expect(first).toMatchObject({
    after: null,
    question: { title: '把镜头 3 移到这一场的最前面？' },
    done: '镜头 3 已经移到这一场的最前面',
  });
  expect(first?.kind === 'move' && first.question.body).toContain('不会重做，也不花钱');
  for (const to of [2, -1, 4]) expect(planMove(row('....'), '3', to)).toBeNull();
  expect(planMove(row('....'), '没有', 0)).toBeNull();
});

test('不能把合成一段的镜头隔开：别的插进来、自己移出去都不行；整段旁边可以', () => {
  // 1 | 2 3 | 4
  expect(planMove(row('.aa.'), '1', 1)).toMatchObject({
    kind: 'blocked',
    reason: '没有移动。镜头 2、3 合成了一段，必须挨着。可以移到这一段的前面或后面，或者先拆开',
    together: [{ number: 2 }, { number: 3 }],
  });
  expect(planMove(row('.aa.'), '2', 0)).toMatchObject({ kind: 'blocked' });
  expect(planMove(row('.aa.'), '1', 2)).toMatchObject({ kind: 'move', after: '3' });
  expect(planMove(row('.aa.'), '4', 1)).toMatchObject({ kind: 'move', after: '1' });
});

test('在段里换先后，已有的视频会过期，要写明', () => {
  const plan = planMove(row('.aa.'), '2', 2);
  expect(plan).toMatchObject({ kind: 'move', after: '3' });
  expect(plan?.kind === 'move' && plan.question.body).toContain('可能过期');
});

test('用键盘挪一格时，碰到合成的一段就整段跳过；自己在段里就在段里换', () => {
  expect(stepOver(row('....'), '2', 1)).toBe(2);
  expect(stepOver(row('....'), '2', -1)).toBe(0);
  // 1 | 2 3 | 4
  expect(stepOver(row('.aa.'), '1', 1)).toBe(2);
  expect(stepOver(row('.aa.'), '4', -1)).toBe(1);
  expect(stepOver(row('.aa.'), '2', 1)).toBe(2);
  // 三个合成一段，也是一次跳过。
  expect(stepOver(row('.aaa.'), '1', 1)).toBe(3);
  // 从段里往外挪，哪里都不行，由 planMove 说明。
  expect(planMove(row('.aa.'), '2', stepOver(row('.aa.'), '2', -1))).toMatchObject({
    kind: 'blocked',
  });
  // 已经在最边上。
  expect(planMove(row('..'), '1', stepOver(row('..'), '1', -1))).toBeNull();
});

const progress = (id: string, changes: Partial<ShotProgress>): ShotProgress => ({
  shotId: id,
  stage: 'not_generated',
  reasons: [],
  candidates: 0,
  hasSelection: false,
  speech: { lines: 0, ready: 0 },
  videoId: null,
  videoAtMs: 0,
  active: null,
  attentionJobId: null,
  attentionHeld: false,
  failure: null,
  ...changes,
});
const failure = { jobId: 'j', kind: 'video', problem: '', stopped: false } as const;

test('一场里每个镜头只算进一处，正在生成的不算待处理', () => {
  const shots = [
    progress('1', { stage: 'selected' }),
    progress('2', { stage: 'to_select' }),
    progress('3', { stage: 'to_select', active: 'busy' }),
    progress('4', { stage: 'selected', attentionJobId: 'j' }),
    progress('5', { failure }),
    progress('6', { stage: 'incomplete' }),
  ];
  expect(countScene(shots)).toEqual({ selected: 1, waiting: 3, active: 1, untouched: 1 });
});

test('下一步：先处理停下来的，再选用，再补缺的；一个镜头只算进一件', () => {
  const shots = [
    progress('1', { stage: 'no_speech' }),
    progress('2', { stage: 'to_select' }),
    progress('3', { stage: 'to_select', active: 'waiting' }),
    progress('4', { stage: 'expired', attentionJobId: 'j' }),
    progress('5', { stage: 'incomplete', failure }),
    progress('6', { stage: 'selected' }),
    progress('7', { stage: 'incomplete' }),
  ];
  const canvas = {
    episode: {
      id: 'e',
      work: { id: 'w' },
      scenes: [{ shots: shots.map(({ shotId }) => ({ id: shotId, number: +shotId })) }],
    },
    references: [
      { kind: 'look', id: 'zhi', name: '阿栀 · 校服', status: 'none' },
      { kind: 'location', id: 'station', name: '旧站台', status: 'approved' },
    ],
  } as unknown as EpisodeCanvas;
  const steps = nextSteps(canvas, shots);
  expect(steps.map(({ key, which, target }) => [key, which, target.id])).toEqual([
    ['waiting', '镜头 4', '4'],
    ['failed', '镜头 5', '5'],
    ['to_select', '镜头 2', '2'],
    ['unapproved', '阿栀 · 校服', 'zhi'],
    ['incomplete', '镜头 7', '7'],
    ['no_speech', '镜头 1', '1'],
  ]);
  expect(nextSteps({ ...canvas, references: [] }, [progress('6', { stage: 'selected' })])).toEqual(
    [],
  );
});
