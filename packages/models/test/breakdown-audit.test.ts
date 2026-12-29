import {
  type BreakdownContent,
  linesOf,
  readSource,
  type ScriptSource,
  shotsOf,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { check } from '../../../test/support/breakdowns.ts';
import {
  correctAnswer,
  MARKED_SCRIPTS,
  type MarkedScript,
  saidIn,
} from '../../../test/support/marked-scripts.ts';
import { createRandom, type Random } from '../../../test/support/random.ts';
import { type BreakdownAnswer, readAnswer } from '../src/index.ts';

/**
 * 照评审的检查写：剧本里每一句真正的台词都标好了，把正确的回答随便弄错几处，漏掉的每个字都要有提醒。
 * 和 findLost 不同，这里不看符号，只看标好的答案，所以能查出符号的范围算错。
 */
function lostSpeech({ lines }: MarkedScript, source: ScriptSource, content: BreakdownContent) {
  const issues = check(source, content);
  const placed = new Set(shotsOf(content).flatMap((shot) => shot.paragraphs));
  return lines.flatMap((marked, index) => {
    const paragraph = index + 1;
    const { t } = marked;
    const seen = Array.from({ length: t.length }, () => false);
    const see = (words: string) => {
      for (let at = t.indexOf(words); at !== -1; at = t.indexOf(words, at + 1)) {
        seen.fill(true, at, at + words.length);
      }
    };
    for (const line of linesOf(content)) {
      if (line.paragraph === paragraph) seen.fill(true, line.start, line.end);
    }
    for (const issue of issues) {
      for (const item of issue.items ?? []) {
        if (item.paragraph === paragraph) (item.words ?? [item.text]).forEach(see);
      }
      if (issue.code === 'uncovered' && issue.paragraphs.includes(paragraph)) see(t);
      if (issue.paragraphs[0] === paragraph) (issue.words ?? []).forEach(see);
    }
    let from = 0;
    const lost = saidIn(marked).flatMap(({ words }) => {
      const start = t.indexOf(words, from);
      from = start + words.length;
      return Array.from(words, (_, at) => start + at).filter(
        (at) => /[\p{L}\p{N}]/u.test(t[at] ?? '') && !seen[at],
      );
    });
    return lost.length === 0
      ? []
      : [
          `${placed.has(paragraph) ? '' : '没有进镜头，'}“${t}”丢了“${lost.map((at) => t[at]).join('')}”`,
        ];
  });
}

/** 弄错一处：漏句、截断引文、记错人、写错段落、整场删掉、乱填不用拍或不是台词。 */
function spoil({ pick, int, chance }: Random, answer: BreakdownAnswer, script: MarkedScript) {
  const shots = answer.scenes.flatMap((scene) => scene.shots);
  if (shots.length === 0) return;
  const shot = pick(shots);
  const line = shot.lines.length > 0 ? pick(shot.lines) : undefined;
  const paragraph = 1 + int(script.lines.length);
  const drop = () => shot.lines.splice(shot.lines.indexOf(line as never), 1);
  const unplace = () => {
    for (const one of shots) {
      one.paragraphs = one.paragraphs.filter((number) => number !== paragraph);
      one.lines = one.lines.filter((own) => own.paragraph !== paragraph);
    }
  };
  pick([
    () => line && drop(),
    () => {
      if (!line) return;
      const text = script.lines[line.paragraph - 1]?.t ?? '';
      const quote = line.quote ?? text.slice(text.search(/[：:]/) + 1);
      const at = 1 + int(quote.length);
      line.quote = chance(0.5) ? quote.slice(0, at) : quote.slice(at);
    },
    () => {
      if (line)
        line.speaker = pick([...script.characters.map(([name]) => name), null, '他', '某人']);
    },
    unplace,
    () => {
      unplace();
      const why = pick(['title', 'heading', 'cast', 'sound', 'note', 'unfilmable'] as const);
      answer.withoutShot.push({ paragraph, why });
    },
    () => answer.notDialogue.push(paragraph),
    () => {
      if (!line) return;
      drop();
      answer.notDialogue.push(line.paragraph);
    },
    () => shot.lines.splice(0),
    () => shot.paragraphs.push(paragraph),
    () => {
      if (line) line.paragraph = paragraph;
    },
    () => answer.scenes.splice(int(answer.scenes.length), 1),
    () => {
      if (line) line.quote = null;
    },
  ])();
}

test('评审写的剧本，回答随便弄错几处：漏掉的台词一个字都不少地列出来', () => {
  let missed = 0;
  for (const [index, [title, script]] of Object.entries(MARKED_SCRIPTS).entries()) {
    const source = readSource(script.lines.map(({ t }) => t));
    for (let round = 0; round < 200; round += 1) {
      const random = createRandom(index * 1000 + round);
      const answer = structuredClone(correctAnswer(script));
      for (let times = 1 + random.int(4); times > 0; times -= 1) spoil(random, answer, script);
      const { content } = readAnswer(source, '', answer);
      expect([title, round, lostSpeech(script, source, content)]).toEqual([title, round, []]);
      if (linesOf(content).length < script.lines.flatMap(saidIn).length) missed += 1;
    }
  }
  // 真的漏过，不是每次都碰巧答对。
  expect(missed).toBeGreaterThan(1000);
});
