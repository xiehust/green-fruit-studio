import { CAMERA_MOVES } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import {
  findVideoModel,
  type SegmentSnapshot,
  type ShotSnapshot,
  VIDEO_MODELS,
  type VideoModel,
} from '../src/index.ts';
import { checkPrompt } from '../src/segment-video.ts';
import { SELF_HOSTED_H3_PROMPT } from '../src/self-hosted-h3.ts';
import { line, person, segment, shot } from './fixtures.ts';

const DRAFT = findVideoModel('self-hosted-fasth3') as VideoModel;
const FINAL = findVideoModel('self-hosted-h3') as VideoModel;

const strike = {
  text: '阿栀 sprints up the slope. At 2 seconds 阿栀 leaps and swings the staff down on 陆沉, who blocks with both arms.',
  sound: 'fast footsteps on gravel, a sharp whoosh, a heavy clang',
};
/** 除了英文，别处都写着中文。 */
const fight = (english: object[] = [strike, { text: 'Dust settles.', sound: 'low wind' }]) =>
  segment({
    characters: [person('阿栀'), person('陆沉')],
    time: '黄昏，逆光',
    blocking: '阿栀在左，陆沉在右',
    location: { ...segment().location, description: '碎石山路' },
    shots: [
      shot(1, {
        cast: ['阿栀', '陆沉'],
        action: '阿栀砸向陆沉',
        lens: '广角',
        english: english[0] as never,
      }),
      shot(2, { action: '尘土落下', english: english[1] as never }),
    ],
  });
const promptOf = (content: SegmentSnapshot, model = DRAFT) => model.prepare(content).request.prompt;
const partOf = (prompt: string, name: string) => prompt.split(`${name}:\n`)[1]?.split('\n\n')[0];
const FOREIGN = /[^\P{L}\p{Script=Latin}]/u;

test.each([DRAFT, FINAL])(
  '$label：没有台词、英文写齐了，提示词里一个中文字也没有，不锁静音',
  (model) => {
    const { request, problems, ownSound } = model.prepare(fight());
    expect(problems).toEqual([]);
    expect(ownSound).toEqual({ isHeard: true, missing: [] });
    expect(request.materials.every(({ kind }) => kind === 'image')).toBe(true);
    expect(request.prompt).not.toMatch(FOREIGN);
    expect(request.prompt).toContain(
      '<Subject 1> sprints up the slope. At 2 seconds <Subject 1> leaps and swings the staff down on <Subject 2>',
    );
    expect(request.prompt).toContain('[Shot 2] At 00:05.000');
    expect(partOf(request.prompt, 'overall_soundscape')).toBe(
      'Clear, detailed sounds synchronized with the picture: [Shot 1] fast footsteps on gravel, a sharp whoosh, a heavy clang. [Shot 2] low wind. No speech, no voices, no singing and no narration.',
    );
    expect(partOf(request.prompt, 'non_diegetic_music')).toBe('None.');
  },
);

test.each([
  ['没有写', [strike], '镜头 2 还没有英文的拍摄说明'],
  ['中文后来改了', [{ ...strike, stale: ['动作'] }, strike], '镜头 1 的动作改过'],
  ['英文里夹着中文', [strike, { text: 'He lifts the 铁棒.', sound: 'wind' }], '“铁棒”'],
  ['声音里夹着中文', [strike, { text: 'He runs.', sound: '风声' }], '“风声”'],
  ['没有写声音', [strike, { text: 'He runs.', sound: ' ' }], '镜头 2 没有写要有什么声音'],
])('缺一样就照旧锁静音，并说清缺什么：%s', (_, english, missing) => {
  const { request, problems, ownSound } = DRAFT.prepare(fight(english));
  expect(problems).toEqual([]);
  expect(ownSound?.isHeard).toBe(false);
  expect(ownSound?.missing.join()).toContain(missing);
  expect(request.materials.at(-1)).toMatchObject({ locked: true, silent: true });
  expect(partOf(request.prompt, 'overall_soundscape')).toContain('No one speaks');
});

test('对不上的英文不会拿去拍，也不会拦住别的', () => {
  const stale = fight([
    { text: '林晚 leaves.', sound: 'wind', stale: ['动作'] },
    { text: 'Dust.', sound: 'wind' },
  ]);
  const { request, problems } = DRAFT.prepare(stale);
  expect(problems).toEqual([]);
  expect(request.prompt).not.toContain('leaves');
  expect(request.prompt).toContain('Action: <Subject 1>砸向<Subject 2>。');
});

test('英文里提到没有出场的角色，换不成编号，要先加进来', () => {
  const { ownSound } = DRAFT.prepare(fight([{ ...strike, text: '林晚 runs.' }, strike]));
  expect(ownSound?.missing.join()).toContain('镜头 1 的英文拍摄说明提到了没有出场的角色“林晚”');
});

test('提交前再查一遍：不锁声音时剩下中文就不能交', () => {
  const content = fight();
  const { request } = DRAFT.prepare(content);
  const broken = { ...request, prompt: request.prompt.replace('low wind', '风声') };
  expect(checkPrompt(SELF_HOSTED_H3_PROMPT, content, request)).toEqual([]);
  expect(checkPrompt(SELF_HOSTED_H3_PROMPT, content, broken).join()).toContain('“风声”');
});

test('有台词的段照旧锁录音，动作有英文时用英文', () => {
  const talk = fight();
  const spoken = {
    ...talk,
    shots: talk.shots.map((one, index) =>
      index === 1 ? { ...one, cast: ['阿栀'], lines: [line('阿栀', '结束了。')] } : one,
    ),
  };
  const { request, problems, ownSound } = DRAFT.prepare(spoken);
  expect(problems).toEqual([]);
  expect(ownSound).toBeNull();
  expect(request.materials.at(-1)).toMatchObject({ kind: 'audio', locked: true });
  expect(request.materials.at(-1)).not.toHaveProperty('silent');
  expect(request.prompt).toContain('sprints up the slope');
  expect(request.prompt).toContain('Time and light: 黄昏，逆光。');
  expect(request.prompt).toContain('<d>[Chinese] 结束了。</d>');
});

test('只写了声音：拍的时候当作没有写英文，提示词一个字都不变', () => {
  const plain = fight([]);
  const without = {
    ...plain,
    shots: plain.shots.map(({ english, ...one }) => one),
  } as SegmentSnapshot;
  const sound = { text: '', sound: 'boots on gravel' };
  const { request, ownSound, inEnglish } = DRAFT.prepare(fight([sound, sound]));
  expect(request).toEqual(DRAFT.prepare(without).request);
  expect(inEnglish).toEqual([]);
  expect(ownSound?.missing.join()).toContain('还没有英文的拍摄说明');
});

test('有台词的段用不上写的声音：那里有中文，画面照样照英文拍', () => {
  const talk = fight([{ ...strike, sound: '脚步声' }]);
  const spoken = {
    ...talk,
    shots: talk.shots.map((one) => ({ ...one, lines: [line('阿栀', '结束了。')], cast: ['阿栀'] })),
  };
  expect(DRAFT.prepare(spoken).request.prompt).toContain('sprints up the slope');
});

test('别的模型不看英文：写没写，提示词都一样', () => {
  const plain = fight([]);
  const without = {
    ...plain,
    shots: plain.shots.map(({ english, ...one }) => one),
  } as SegmentSnapshot;
  for (const model of VIDEO_MODELS.filter(({ readsEnglish }) => !readsEnglish)) {
    expect(model.prepare(fight([{ ...strike, text: '林晚 runs.' }, strike]))).toEqual(
      model.prepare(without),
    );
    expect(promptOf(fight(), model)).toBe(promptOf(without, model));
  }
});

test('没有写英文时，自部署 H3 的提示词和以前一样', () => {
  const plain = segment();
  expect(promptOf(plain)).toContain('Chinese text outside <d>');
  expect(DRAFT.prepare(plain).ownSound?.missing).toEqual(['镜头 1 还没有英文的拍摄说明']);
});

test.each([DRAFT, FINAL])(
  '$label：写了英文的镜头，景别和运镜只照英文；没有写的照选的加',
  (model) => {
    const both = fight([{ ...strike, text: 'Close on 阿栀, then the camera whips back.' }]);
    const [first, second] = both.shots as [ShotSnapshot, ShotSnapshot];
    const chosen = { size: 'close', cameraMove: 'static' } as const;
    const { prompt } = model.prepare({
      ...both,
      shots: [
        { ...first, ...chosen },
        { ...second, ...chosen },
      ],
    }).request;
    const [one = '', two = ''] = prompt.split('\n').filter((text) => /^\[Shot \d\]/.test(text));
    expect(one).toBe(
      '[Shot 1] A shot shows <Subject 1> and <Subject 2> in <Subject 3>. Close on <Subject 1>, then the camera whips back.',
    );
    expect(two).toContain('the shot cuts to a close-up of');
    expect(two).toContain('The camera holds its position.');
  },
);

test('没有写英文的，每种运镜都只说怎样动，不限定快慢和幅度', () => {
  for (const cameraMove of CAMERA_MOVES) {
    const { prompt } = DRAFT.prepare(segment({ shots: [shot(1, { cameraMove })] })).request;
    const line = prompt.split('\n').find((text) => text.startsWith('[Shot 1]')) ?? '';
    expect(line, cameraMove).toMatch(/The camera [a-z]/);
    expect(line, cameraMove).not.toMatch(/slow|little|slight|locked|does not change/);
  }
});

test('英文提到同一段里有、这个镜头却没有出场的人：说清是谁，不拦；加进出场角色就不提', () => {
  // 第二个镜头没有人出场。
  const english = [
    strike,
    { text: 'Over 陆沉 and his shoulder, dust settles.', sound: 'low wind' },
  ];
  const content = fight(english);
  const { notes, problems, ownSound } = DRAFT.prepare(content);
  expect(problems).toEqual([]);
  expect(ownSound?.isHeard).toBe(true);
  const about = (list: string[]) => list.filter((note) => note.includes('没有在这个镜头出场'));
  expect(about(notes)).toEqual([
    '镜头 2 的英文拍摄说明提到了“陆沉”，但没有在这个镜头出场。人在画面里的，先加进出场角色；不在画面里的，改写成不提名字',
  ]);
  const [first, second] = content.shots as [ShotSnapshot, ShotSnapshot];
  const added = { ...content, shots: [first, { ...second, cast: ['陆沉'] }] };
  expect(about(DRAFT.prepare(added).notes)).toEqual([]);
});

test('英文里既有没出场的角色，又夹着中文：分开说，名字不当成别的文字', () => {
  const mixed = { ...strike, text: '林晚 lifts the 铁棒.' };
  expect(DRAFT.prepare(fight([mixed, strike])).ownSound?.missing).toEqual([
    '镜头 1 的英文拍摄说明提到了没有出场的角色“林晚”，人在画面里的，先加进出场角色；不在画面里的，改写成不提名字',
    '镜头 1 的英文拍摄说明里还有别的文字“铁棒”，要换成英文',
  ]);
});

test('画外说话的人：提到他的声音是对的，不提醒，提示词里也没有把他写进画面', () => {
  const english = { text: '阿栀 turns toward the voice of 陆沉.', sound: 'rain' };
  const said = (offscreen: boolean) =>
    segment({
      characters: [person('阿栀'), { ...person('陆沉'), look: null }],
      shots: [shot(1, { cast: ['阿栀'], english, lines: [line('陆沉', '是我。', { offscreen })] })],
    });
  const { request, notes, problems } = DRAFT.prepare(said(true));
  expect(problems).toEqual([]);
  expect(notes.join()).not.toContain('没有在这个镜头出场');
  expect(request.prompt).toContain('A shot shows <Subject 1> in <Subject 2>.');
  expect(request.prompt).toContain('turns toward the voice of the unseen speaker 1.');
  // 写成在画面里说的，人就该出场，仍然要提。
  expect(DRAFT.prepare(said(false)).notes.join()).toContain('提到了“陆沉”');
});

test('分不清是谁的、整段没有出场的，都不用英文；英文名字没有出场的先拦下，不当成别的文字', () => {
  const shared = ['陆沉', '林晚'].map((id) => ({ name: '老周', characterId: id, current: true }));
  const will = { name: 'Will', characterId: 'Will', current: true };
  const prepare = (text: string) => {
    const content = fight([{ ...strike, text }, strike]);
    return DRAFT.prepare({ ...content, names: [...content.names, ...shared, will] });
  };
  const unsure = prepare('老周 waves both hands.');
  expect(unsure.ownSound?.missing.join()).not.toContain('没有出场');
  expect(unsure.ownSound?.missing.join()).toContain('还有别的文字“老周”');
  expect(unsure.request.prompt).not.toContain('waves both hands');
  expect(prepare('林晚 waves both hands.').request.prompt).not.toContain('waves both hands');
  const named = prepare('Will waves both hands.');
  expect(named.ownSound).toEqual({ isHeard: true, missing: [] });
  expect(named.request.prompt).toContain('waves both hands');
  expect(named.problems.join()).toContain('提到了没有出场的角色“Will”');
});
