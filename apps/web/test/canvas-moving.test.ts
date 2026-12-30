import type { BatchQuote, EpisodeCanvas, ShotProgress } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { planMove, stepOver } from '../src/canvas/moving.ts';
import { nextSteps } from '../src/canvas/Overview.tsx';
import { countActive, countStates, describeRest, marksOf } from '../src/canvas/state.ts';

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
  onlyCandidate: null,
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
  expect(countStates(shots)).toEqual({ selected: 1, todo: 3, busy: 1, none: 1 });
});

test('机器没开、查不到进展的不算生成中，写明在等什么', () => {
  const off = progress('1', { active: 'off' });
  const stalled = progress('2', { active: 'stalled' });
  const busy = progress('3', { active: 'busy' });
  expect(countStates([off, stalled, busy])).toEqual({ selected: 0, todo: 2, busy: 1, none: 0 });
  expect(countActive([off, stalled, busy, progress('4', { active: 'paused' })])).toEqual({
    going: 1,
    idle: ['1 个镜头机器没开', '1 个镜头查不到进展'],
  });
  expect(describeRest([off])).toMatch(/^1 个镜头机器没开，恢复之后会自动接着做/);
  expect(describeRest([off])).not.toContain('正在做');
  expect(describeRest([off, busy])).toContain('其余的正在做');
  expect(describeRest([busy])).toBe('剩下的正在做，做好了再选用。');
  expect(marksOf(off).video).toEqual({ tone: 'warn', text: '机器没开' });
  expect(marksOf(busy).video.text).toBe('正在做');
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
  expect(steps.map(({ key, which, target }) => [key, which, target?.id])).toEqual([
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

test('配音都好了，下一步换成接着生成视频，写着和报价框一样的个数和金额；还在配的先不说', () => {
  const spoken = { lines: 1, ready: 1 };
  const shots = [
    progress('1', { speech: spoken }),
    progress('2', { speech: spoken }),
    progress('3', {}),
  ];
  const canvas = {
    episode: {
      id: 'e',
      work: { id: 'w' },
      scenes: [{ shots: shots.map(({ shotId }) => ({ id: shotId, number: +shotId })) }],
    },
    references: [],
  } as unknown as EpisodeCanvas;
  const item = (id: string) => ({
    sceneId: 's',
    shots: [{ id, number: +id }],
    included: true,
    speech: null,
    video: { simulated: false, cents: 250, candidates: 1 },
  });
  const quote = { items: [item('1'), item('2'), item('3')], blocked: [] } as unknown as BatchQuote;
  const [first, ...others] = nextSteps(canvas, shots, quote);
  expect(first).toMatchObject({
    text: '配音好了，接着生成视频',
    which: '3 个视频 · 7.50 元',
    fills: true,
  });
  expect(others).toEqual([]);
  // 还有一个正在配音；只有不用配音的；没有读到报价。
  const speaking = progress('4', { stage: 'no_speech', active: 'busy' });
  const silent = { items: [item('3')], blocked: [] } as unknown as BatchQuote;
  for (const [own, found] of [
    [[...shots, speaking], quote],
    [shots, silent],
    [shots, 'unread'],
  ] as const) {
    expect(nextSteps(canvas, own, found).map(({ key }) => key)).toEqual(['not_generated']);
  }

  // 有的没有配成，或者中途又加了有台词的：写补齐整集，不说配音好了，也不另写一行还没有配音。
  const unspoken = progress('4', { stage: 'no_speech', speech: { lines: 1, ready: 0 } });
  const speech = {
    ...item('4'),
    speech: { lines: 1, cents: 1, real: { lines: 0, cents: 0, voices: [] } },
    video: null,
  };
  const mixed = { items: [item('1'), speech], blocked: [] } as unknown as BatchQuote;
  const [again, ...rest] = nextSteps(canvas, [shots[0] as ShotProgress, unspoken], mixed);
  expect(again).toMatchObject({
    text: '补齐整集',
    which: '1 句配音、1 个视频 · 2.50 元，另有 0.01 元（模拟）',
  });
  expect(rest).toEqual([]);
});
