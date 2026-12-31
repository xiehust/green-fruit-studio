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
  expect(ownSound?.missing.join()).toContain(
    '镜头 1 的英文拍摄说明提到了没有出场的角色“林晚”，先加进出场角色',
  );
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
    '镜头 2 的英文拍摄说明提到了“陆沉”，但没有在这个镜头出场。先加进出场角色，或者改写这一处',
  ]);
  const [first, second] = content.shots as [ShotSnapshot, ShotSnapshot];
  const added = { ...content, shots: [first, { ...second, cast: ['陆沉'] }] };
  expect(about(DRAFT.prepare(added).notes)).toEqual([]);
});

test('英文里既有没出场的角色，又夹着中文：分开说，名字不当成别的文字', () => {
  const mixed = { ...strike, text: '林晚 lifts the 铁棒.' };
  expect(DRAFT.prepare(fight([mixed, strike])).ownSound?.missing).toEqual([
    '镜头 1 的英文拍摄说明提到了没有出场的角色“林晚”，先加进出场角色，或者改写这一处',
    '镜头 1 的英文拍摄说明里还有别的文字“铁棒”，要换成英文',
  ]);
});
