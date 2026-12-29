import { setTimeout as sleep } from 'node:timers/promises';
import type { SceneHeading, Span } from '@green-fruit/shared';
import { type BreakdownAnswer, readPromptedScript } from './breakdown-prompt.ts';
import { type GuessedLine, guessParagraphs } from './format-rules.ts';
import { type TextModel, TextModelError } from './text.ts';
import type { TextModelChoice } from './text-price.ts';

/** 没有设置文字模型时用它。 */
export const SIMULATED_TEXT_MODEL: TextModelChoice = {
  id: null,
  model: 'format-rules',
  label: '模拟拆分（只按格式，不理解剧情）',
  simulated: true,
  price: null,
};

/**
 * 模拟的文字模型：只按格式规则拆，不联网，也不花钱。它读到的、输出的都和真实模型一样，
 * 结果也同样要经过核对。
 */
export function createSimulatedTextModel({ delayMs }: { delayMs: number }): TextModel {
  const { model, label, simulated } = SIMULATED_TEXT_MODEL;
  return {
    label,
    simulated,
    async generateJson({ user, signal, onProgress }) {
      const { paragraphs, names } = readPromptedScript(user);
      const raw = JSON.stringify(splitByFormat(paragraphs, names));
      // 分几次报告进度，和流式输出一样。
      const steps = 5;
      for (let step = 1; step <= steps; step += 1) {
        await sleep(delayMs / steps, undefined, signal ? { signal } : {}).catch(() => {
          throw new TextModelError('interrupted', '请求中断了');
        });
        onProgress?.(Math.round((raw.length * step) / steps));
      }
      return {
        value: JSON.parse(raw),
        raw,
        model,
        usage: {
          inputTokens: Math.ceil(user.length * 1.2),
          outputTokens: Math.ceil(raw.length / 2),
          cachedInputTokens: 0,
        },
        requestId: null,
      };
    },
  };
}

type Scene = BreakdownAnswer['scenes'][number];
type Shot = Scene['shots'][number];

/** 5 秒念得完的字数：只有一句时，和有两句时合计。和提示词里要求真实模型的一样。 */
const ONE_LINE_MAX = 20;
const TWO_LINES_MAX = 17;

function splitByFormat(paragraphs: readonly string[], known: string[]): BreakdownAnswer {
  const { people, guesses, mentioned } = guessParagraphs(paragraphs, known);
  const scenes: Scene[] = [];
  const withoutShot: BreakdownAnswer['withoutShot'] = [];
  const notDialogue: number[] = [];
  let heading: SceneHeading = { location: '', time: '', setting: null };
  let isNewScene = true;

  const addShot = (paragraph: number, shot: Partial<Shot>) => {
    if (isNewScene || scenes.length === 0) {
      const { location, time, setting } = heading;
      scenes.push({ location: location || null, time, setting, shots: [] });
      isNewScene = false;
    }
    const isFirst = scenes.at(-1)?.shots.length === 0;
    const size = isFirst ? 'wide' : shot.lines ? 'medium_close' : 'medium';
    scenes.at(-1)?.shots.push({
      paragraphs: [paragraph],
      size,
      camera: 'static',
      action: '',
      cast: [],
      lines: [],
      ...shot,
    });
  };
  const toLine = (paragraph: number, line: GuessedLine, quote: string) => ({
    paragraph,
    quote,
    speaker: line.speaker,
    tone: line.tone,
    offscreen: line.offscreen,
  });

  for (const [index, guess] of guesses.entries()) {
    const paragraph = index + 1;
    const text = paragraphs[index] ?? '';
    if (guess.kind === 'blank') continue;
    if (guess.kind === 'omit') {
      withoutShot.push({ paragraph, why: guess.why });
      if (guess.heading) {
        // 连着几行标题说的是同一场，例如“时间：夜”下面是“地点：站台”。
        heading = isNewScene ? combine(heading, guess.heading) : guess.heading;
        isNewScene = true;
      }
      continue;
    }
    if (guess.kind === 'narration') {
      const lines = guess.lines.map((line) =>
        toLine(paragraph, line, text.slice(line.start, line.end)),
      );
      const cast = [...mentioned(text)].filter((name) => !NARRATOR.test(name));
      const action = guess.action || '画面里有人说话';
      addShot(paragraph, { action, cast, ...(lines.length > 0 ? { lines } : {}) });
      if (guess.notDialogue) notDialogue.push(paragraph);
      continue;
    }
    for (const line of guess.lines) {
      const { speaker, offscreen } = line;
      const visible = speaker && !offscreen && !NARRATOR.test(speaker) ? [speaker] : [];
      for (const quote of cutLong(text, line)) {
        const shot = isNewScene ? undefined : scenes.at(-1)?.shots.at(-1);
        const length = shot?.lines.reduce((sum, one) => sum + (one.quote?.length ?? 0), 0) ?? 0;
        const fits = length === 0 || length + quote.length <= TWO_LINES_MAX;
        if (shot && shot.lines.length < 2 && fits) {
          shot.lines.push(toLine(paragraph, line, quote));
          if (!shot.paragraphs.includes(paragraph)) shot.paragraphs.push(paragraph);
          shot.cast = [...new Set([...shot.cast, ...visible])];
        } else {
          const action = visible.length > 0 ? `${speaker}说话` : '画面里没有人说话';
          addShot(paragraph, {
            action,
            cast: visible,
            lines: [toLine(paragraph, line, quote)],
          });
        }
      }
    }
    if (guess.lines.length === 0) addShot(paragraph, { action: text.trim() });
  }
  return {
    characters: people
      .filter((name) => paragraphs.some((text) => text.includes(name)))
      .map((name) => ({ name, aliases: [] })),
    props: [],
    scenes,
    withoutShot,
    notDialogue,
  };
}
/** 只有声音的人，不算出场。 */
const NARRATOR = /^(?:旁白|画外音|畫外音|广播|廣播|系统|系統)$/;

const combine = (a: SceneHeading, b: SceneHeading): SceneHeading => ({
  location: b.location || a.location,
  time: b.time || a.time,
  setting: b.setting ?? a.setting,
});

/** 太长的台词在标点处切开，分给几个镜头。 */
function cutLong(text: string, { start, end }: Span): string[] {
  const pieces: string[] = [];
  for (const [part] of text
    .slice(start, end)
    .matchAll(/[^，。！？；,.!?;]*[，。！？；,.!?;…—~～]*/g)) {
    const last = pieces.at(-1);
    if (part === '') continue;
    if (last !== undefined && (last.length + part.length <= ONE_LINE_MAX || !/\p{L}/u.test(part))) {
      pieces[pieces.length - 1] = last + part;
    } else {
      pieces.push(part);
    }
  }
  return pieces.map((piece) => piece.trim()).filter((piece) => piece !== '');
}
