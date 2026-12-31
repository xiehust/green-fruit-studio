import { expect, test } from 'vitest';
import { findVideoModel, isEnglish, type VideoModel, voiceInputOf } from '../src/index.ts';
import { line, person, segment, shot } from './fixtures.ts';

/** 不先配音，照标准音直接拍，见 ADR 0032。 */
const FINAL = findVideoModel('self-hosted-h3') as VideoModel;
const spokenLine = (who: string, text: string, tone = '') => ({
  ...line(who, text, { tone }),
  speech: null,
});
const talk = (changes: object = {}) =>
  segment({
    characters: [person('阿栀'), person('陆沉')],
    time: '深夜',
    blocking: '阿栀在左',
    voice: { characterId: '阿栀', referenceId: '标准音', mediaId: '声音' },
    shots: [
      shot(7, {
        durationMs: 5000,
        action: '阿栀看着陆沉',
        cast: ['阿栀', '陆沉'],
        english: { text: '阿栀 stares at 陆沉.', sound: 'rain on a tin roof' },
        lines: [spokenLine('阿栀', '你来了。', 'quiet, relieved.'), spokenLine('陆沉', '嗯。')],
      }),
    ],
    ...changes,
  });

test('台词以外一个中文都没有；只有带着标准音的那个人照它说，别人写明是另一种声音；现场声一起要', () => {
  const { request, problems } = FINAL.prepare(talk());
  expect(problems).toEqual([]);
  const { prompt, materials } = request;
  expect(isEnglish(prompt.replace(/<d>.*?<\/d>/g, ''))).toBe(true);
  expect(prompt).toContain(
    '<Subject 1> (S1) says (delivery: quiet, relieved), using the voice timbre of <Audio 1>, <d>[Chinese] 你来了。</d>',
  );
  expect(prompt).toContain(
    '<Subject 2> (S2) says, in a clearly different voice of their own, <d>[Chinese] 嗯。</d>',
  );
  expect(prompt).toContain('[reference generation + audio reference]');
  expect(prompt).toContain('without copying its words');
  expect(prompt).toContain('never dropping to silence: rain on a tin roof.');
  expect(prompt).toContain('None. No music');
  expect(materials.filter(({ kind }) => kind === 'audio')).toEqual([
    { kind: 'audio', label: '阿栀 的标准音，只照它的音色说', voice: true },
  ]);
  // 请它几时说，和提示词里写的是同一份，做好之后照着核对。
  const { voice } = voiceInputOf(talk());
  expect(voice).toMatchObject({ speakerId: '阿栀', referenceId: '标准音', mediaId: '声音' });
  expect(voice?.lines.map(({ characterId }) => characterId)).toEqual(['阿栀', '陆沉']);
  expect(voiceInputOf(segment())).toEqual({});
});

test('混进了中文会被查出来，不拿去拍；没有写要有什么声音的也能拍', () => {
  const chinese = talk();
  const [first] = chinese.shots;
  if (!first?.english) throw new Error('没有');
  const mixed = {
    ...chinese,
    shots: [{ ...first, lines: [spokenLine('阿栀', '你来了。', '着急')] }],
  };
  expect(FINAL.prepare(mixed).problems.join()).toContain('模型会念出来');
  const quiet = { ...chinese, shots: [{ ...first, english: { ...first.english, sound: '' } }] };
  const { request, problems } = FINAL.prepare(quiet);
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('footsteps, cloth and the place itself');
});
