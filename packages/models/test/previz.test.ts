import type { PrevizBeat } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import {
  type ComparedSegment,
  compareSegments,
  findVideoModel,
  type PrevizSnapshot,
  type VideoModel,
} from '../src/index.ts';
import { line, person, segment, shot } from './fixtures.ts';

const model = (id: string) => findVideoModel(id) as VideoModel;
const [H3, MAGI] = [model('self-hosted-fasth3'), model('magi-2')];
const WITHOUT = ['self-hosted-magi-2', 'simulated:MiniMax-H3'];

const beat = (startMs: number, endMs: number, text: string): PrevizBeat => ({
  startMs,
  endMs,
  text,
});
const previz = (changes: Partial<PrevizSnapshot> = {}): PrevizSnapshot => ({
  id: '白模一',
  number: 2,
  trackId: '每一帧',
  shots: [
    { id: '镜头1', startMs: 0, endMs: 3000 },
    { id: '镜头2', startMs: 3000, endMs: 5000 },
  ],
  people: [
    { name: '阿栀', color: 'orange', characterId: '阿栀' },
    { name: '陆沉', color: 'blue', characterId: '陆沉' },
    { name: '路人', color: 'green', characterId: null },
  ],
  beats: [
    beat(0, 1500, '阿栀冲向陆沉'),
    beat(1500, 4000, '陆沉闪开，阿栀扑空'),
    beat(4000, 5000, '两人对视'),
  ],
  ...changes,
});
const fight = (changes: Partial<PrevizSnapshot> | null = {}) =>
  segment({
    characters: [person('阿栀'), person('陆沉')],
    blocking: '阿栀在右',
    shots: [
      shot(1, {
        durationMs: 3000,
        cast: ['阿栀', '陆沉'],
        action: '交手',
        size: 'close',
        cameraMove: 'static',
        lens: '长焦',
      }),
      shot(2, { durationMs: 2000, cast: ['阿栀', '陆沉'], action: '停下' }),
    ],
    ...(changes ? { previz: previz(changes) } : {}),
  });

test('H3：带上白模的视频，写明只要动作和运镜、谁是哪个小人；镜头里写的景别、运镜和站位让给白模', () => {
  const { request, problems, notes } = H3.prepare(fight());
  expect(problems).toEqual([]);
  expect(request.materials.filter(({ kind }) => kind !== 'image')).toEqual([
    { kind: 'video', previzId: '白模一', label: expect.stringContaining('第 2 版') },
    expect.objectContaining({ kind: 'audio', locked: true, silent: true }),
  ]);
  const { prompt } = request;
  expect(prompt).toContain('come from the orange mannequin in <Video 1>');
  expect(prompt).toContain('come from the blue mannequin in <Video 1>');
  expect(prompt).toContain('the green mannequin in <Video 1> is an unnamed extra');
  expect(prompt).toContain('Never copy its plain grey look');
  expect(prompt).toContain('following the choreography and camera of <Video 1>');
  for (const text of [
    'A close-up',
    'The camera holds',
    '长焦',
    '阿栀',
    'Positions in the first frame',
  ]) {
    expect(prompt).not.toContain(text);
  }
  // 跨过切镜的，两边各写自己的那一截。
  const [first = '', second = ''] = prompt.split('\n').filter((one) => /^\[Shot \d\]/.test(one));
  expect(first).toContain('From 00:01.500 to 00:03.000: <Subject 2>闪开，<Subject 1>扑空。');
  expect(second).toContain('From 00:03.000 to 00:04.000: <Subject 2>闪开，<Subject 1>扑空。');
  expect(notes.join()).toContain('都照它');
  // 镜头里没有写名字，按秒动作里写了，不用再提醒。
  expect(notes.join()).not.toContain('都没有提到');
});

test.each(['self-hosted-fasth3', 'self-hosted-h3'])(
  '%s：白模和英文的拍摄说明一起用：照着白模的画面，按秒动作的中文不写，不锁声音',
  (id) => {
    const english = [
      { text: '阿栀 charges at 陆沉 and swings; 陆沉 sidesteps at 1.5 seconds.', sound: 'running' },
      { text: 'Both stop and glare at each other.', sound: 'panting wind' },
    ];
    const views = (angle: number) => ({
      start: { height: 1.6, angle, span: 4 },
      end: { height: 1.6, angle, span: 2 },
      travel: 0,
    });
    const [one, two] = previz().shots as [
      PrevizSnapshot['shots'][number],
      PrevizSnapshot['shots'][number],
    ];
    const plain = fight({
      shots: [
        { ...one, views: views(0) },
        { ...two, views: views(90) },
      ] as never,
    });
    const content = {
      ...plain,
      shots: plain.shots.map((one, index) => ({ ...one, english: english[index] as never })),
    };
    const { request, problems, ownSound } = model(id).prepare(content);
    expect(problems).toEqual([]);
    expect(ownSound).toEqual({ isHeard: true, missing: [] });
    expect(request.materials.filter(({ kind }) => kind !== 'image')).toEqual([
      { kind: 'video', previzId: '白模一', label: expect.stringContaining('第 2 版') },
    ]);
    const { prompt } = request;
    expect(prompt).not.toMatch(/[^\P{L}\p{Script=Latin}]/u);
    expect(prompt).toContain('<Subject 1> charges at <Subject 2> and swings');
    expect(prompt).toContain('come from the orange mannequin in <Video 1>');
    expect(prompt).toContain('The camera path, framing and lens match <Video 1>');
    // 少了这几句，小人会留在成片里，或者不照白模切镜。
    for (const text of [
      'which is only a stand-in for this person',
      'No mannequin, faceless dummy or plain orange or blue or green figure ever appears.',
      'every mannequin is replaced by the person it stands in for',
      // 景别照白模的，写了英文也不丢。
      '[Shot 1] A full shot shows',
      '[Shot 2] At 00:03.000, the shot cuts to',
      'This is a hard cut to a clearly different camera angle, about 90 degrees around the subjects, at the same moment <Video 1> cuts.',
      'The camera pushes in',
    ]) {
      expect(prompt).toContain(text);
    }
    expect(prompt).toContain('[Shot 1] running. [Shot 2] panting wind.');
    // 缺一个镜头的英文，就照旧锁静音，按秒动作仍然写进那个镜头。
    const [first, second] = content.shots;
    const partly = { ...content, shots: [first, { ...second, english: undefined }] } as never;
    const silent = model(id).prepare(partly);
    expect(silent.problems).toEqual([]);
    expect(silent.request.materials.at(-1)).toMatchObject({ kind: 'audio', silent: true });
    expect(silent.request.prompt).toContain('From 00:03.000 to 00:04.000: <Subject 2>闪开');
    expect(silent.request.prompt).not.toContain('From 00:01.500');
  },
);

test('H3：9 张参考图之外还放得下白模；带着台词时照样锁录音', () => {
  const content = fight();
  const many = {
    ...content,
    characters: [person('阿栀'), person('陆沉'), person('林晚')],
    shots: [
      {
        ...shot(1),
        durationMs: 3000,
        cast: ['阿栀', '陆沉', '林晚'],
        lines: [line('阿栀', '走。')],
      },
      { ...shot(2), durationMs: 2000, cast: ['阿栀'] },
    ],
  };
  const { request, problems } = H3.prepare(many);
  expect(problems).toEqual([]);
  expect(request.materials.filter(({ kind }) => kind === 'image')).toHaveLength(9);
  expect(request.materials.at(-1)).toMatchObject({ kind: 'audio', locked: true });
  expect(request.prompt).toContain('<d>[Chinese] 走。</d>');
});

test('MAGI-2 官方接口：写成 @视频1，说明取什么、不要什么；按秒动作对应到秒', () => {
  const { request, problems } = MAGI.prepare(fight());
  expect(problems).toEqual([]);
  expect(request.materials.filter(({ kind }) => kind === 'video')).toHaveLength(1);
  expect(request.prompt).toContain('@视频1：灰色的 3D 动作预演。只取其中的运镜');
  expect(request.prompt).toContain(
    '橙色的小人是人物1，蓝色的小人是人物2，绿色的小人是没有名字的路人',
  );
  expect(request.prompt).toContain('第 0 秒到第 1.5 秒：人物1冲向人物2。');
  expect(request.prompt).toContain('运镜、景别和构图照着 @视频1 同一时间的画面');
  expect(request.prompt).not.toContain('特写。');
});

test.each(WITHOUT)('%s 不收参考视频：写明这一次不带，按秒动作照样写进提示词', (id) => {
  const { request, problems, notes } = model(id).prepare(fight());
  expect(problems).toEqual([]);
  expect(request.materials.every(({ kind }) => kind !== 'video')).toBe(true);
  expect(notes.join()).toContain('不收参考视频，这一次不带白模');
  expect(request.prompt).toContain('人物1冲向人物2');
  // 没有画面可照，镜头里写的景别和运镜仍然要。
  expect(request.prompt).toContain('特写');
});

test('没有白模的，提示词和以前一个字不差；没有带的时候也查得出多写的编号', () => {
  for (const one of [H3, MAGI]) {
    const { request } = one.prepare(fight(null));
    expect(request.prompt).not.toMatch(/Video 1|@视频/);
  }
  const written = segment({ shots: [shot(1, { action: '照着 @视频1 走' })] });
  expect(MAGI.prepare(written).problems.join()).toContain('动作里写了“@视频1”');
});

test('白模和这一段的时长、切镜对不上，或者里面写到没有出场的人：不能提交，写明怎么办', () => {
  const shorter = fight({ shots: [{ id: '镜头1', startMs: 0, endMs: 4000 }] });
  expect(H3.prepare(shorter).problems).toEqual([expect.stringContaining('去掉白模')]);
  const moved = fight({
    shots: [
      { id: '镜头1', startMs: 0, endMs: 2000 },
      { id: '镜头2', startMs: 2000, endMs: 5000 },
    ],
  });
  expect(H3.prepare(moved).problems.join()).toContain('切镜的时间变过');
  const stranger = fight({ beats: [beat(0, 2000, '林晚跑过来')] });
  expect(H3.prepare(stranger).problems.join()).toContain('没有出场的角色“林晚”');
});

test('白模里少了谁、多了谁，都提醒', () => {
  const { notes } = H3.prepare(
    fight({
      people: [
        { name: '阿栀', color: 'orange', characterId: '阿栀' },
        { name: '林晚', color: 'white', characterId: '林晚' },
      ],
    }),
  );
  expect(notes.join()).toContain('白模里没有陆沉');
  expect(notes.join()).toContain('白模里有林晚，但这一段没有让他们出场');
});

test('换了一版就可能过期；模型不收参考视频时，只有按秒动作变了才算', () => {
  const compared = (
    content: ReturnType<typeof fight>,
    followsPreviz: boolean,
  ): ComparedSegment => ({
    segment: content,
    location: { ownerId: '站台', number: 1 },
    looks: new Map(),
    imageIds: new Set(),
    speech: new Map(),
    readsEnglish: false,
    followsPreviz,
  });
  const diff = (after: ReturnType<typeof fight>, follows: boolean) =>
    compareSegments(compared(fight(), follows), compared(after, follows)).map(
      ({ what, before, after: now }) => [what, before, now],
    );
  const next = fight({ id: '白模二', number: 3 });
  expect(diff(next, true)).toEqual([['白模改过了', '第 2 版', '第 3 版']]);
  expect(diff(next, false)).toEqual([]);
  expect(diff(fight({ id: '白模二', number: 3, beats: [] }), false)).toHaveLength(1);
  expect(diff(fight(null), true)).toEqual([['去掉了白模', '第 2 版', '没有白模']]);
  expect(diff(fight(), true)).toEqual([]);
});

test('镜头怎样拍的也写成话：景别、机位高低、怎样动，切到多远的角度；说的和白模是同一份数', () => {
  const view = (height: number, angle: number, span: number) => ({ height, angle, span });
  const shots = [
    {
      ...{ id: '镜头1', startMs: 0, endMs: 3000 },
      views: { start: view(1.4, 0, 3), end: view(1.4, 30, 1.6), travel: 2 },
    },
    {
      ...{ id: '镜头2', startMs: 3000, endMs: 5000 },
      views: { start: view(0.4, -60, 1), end: view(0.4, -60, 1), travel: 0 },
    },
  ];
  const english = H3.prepare(fight({ shots }));
  expect(english.problems).toEqual([]);
  expect(english.request.prompt).toContain('[Shot 1] A full shot shows');
  expect(english.request.prompt).toContain(
    'The camera tracks along with the action, arcs about 30 degrees to the right around the subjects, pushes in to a medium shot.',
  );
  expect(english.request.prompt).toContain(
    'the shot cuts to a medium close-up from a low angle of',
  );
  expect(english.request.prompt).toContain(
    'about 90 degrees around the subjects, at the same moment',
  );
  expect(english.request.prompt).toContain('The camera holds its position.');
  const chinese = MAGI.prepare(fight({ shots }));
  expect(chinese.problems).toEqual([]);
  expect(chinese.request.prompt).toContain(
    '第 3 秒硬切，换到明显不同的角度，绕过去约 90 度。近景，低机位。',
  );
  expect(chinese.request.prompt).toContain('摄影机跟着动作移动，向右环绕约 30 度，推近到中景。');
});
