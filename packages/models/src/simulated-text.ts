import { setTimeout as sleep } from 'node:timers/promises';
import {
  isNarrator,
  isPronoun,
  mentionedNames,
  narrationOf,
  readSource,
  type SceneHeading,
  type ScriptSource,
  type Span,
} from '@green-fruit/shared';
import { type BreakdownAnswer, readPromptedScript } from './breakdown-prompt.ts';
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
      const raw = JSON.stringify(splitByFormat(readSource(paragraphs), names));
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

function splitByFormat(source: ScriptSource, known: string[]): BreakdownAnswer {
  const { paragraphs, infos } = source;
  const listed = infos.flatMap(({ names, speech, maybe }) => [
    ...names,
    ...[...speech, ...maybe].flatMap(({ speaker }) => speaker ?? []),
  ]);
  const people = [...new Set([...listed, ...known])].filter((name) => !isPronoun(name));
  const scenes: Scene[] = [];
  let heading: SceneHeading = { location: '', time: '', setting: null };
  let isNewScene = true;
  const lastShot = () => scenes.at(-1)?.shots.at(-1);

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

  for (const [index, text] of paragraphs.entries()) {
    const number = index + 1;
    const info = infos[index];
    if (!info) continue;
    if (info.heading) {
      // 连着几行标题说的是同一场，例如“时间：夜”下面是“地点：站台”。
      heading = isNewScene ? combine(heading, info.heading) : info.heading;
      isNewScene = true;
    }
    if (info.kind !== 'dialogue' && info.kind !== 'text') continue;

    const mentioned = [...mentionedNames(text, people)];
    const cast = mentioned.filter((name) => !isNarrator(name));
    // 引号里的话当台词；冒号后面、又不知道是不是在说话的，留给主人决定。
    const spoken = [
      ...info.speech,
      ...info.maybe.filter((span) => span.label === '' || span.speaker),
    ].sort((a, b) => a.start - b.start);
    if (info.kind === 'text') {
      const lines = spoken.map((span) => ({
        paragraph: number,
        quote: text.slice(span.start, span.end),
        speaker: span.speaker ?? nearestName(text, span, cast),
        tone: '',
        offscreen: false,
      }));
      const action = narrationOf(source, number) || '画面里有人说话';
      addShot(number, { action, cast, ...(lines.length > 0 ? { lines } : {}) });
      continue;
    }

    for (const span of spoken) {
      const { speaker, offscreen } = span;
      for (const quote of cutLong(text, span)) {
        const line = { paragraph: number, quote, speaker, tone: '', offscreen };
        const shot = isNewScene ? undefined : lastShot();
        const length = shot?.lines.reduce((sum, one) => sum + (one.quote?.length ?? 0), 0) ?? 0;
        const visible = speaker && !offscreen && !isNarrator(speaker) ? [speaker] : [];
        if (
          shot &&
          shot.lines.length < 2 &&
          (length === 0 || length + quote.length <= TWO_LINES_MAX)
        ) {
          shot.lines.push(line);
          if (!shot.paragraphs.includes(number)) shot.paragraphs.push(number);
          shot.cast = [...new Set([...shot.cast, ...visible])];
        } else {
          const action = speaker && visible.length > 0 ? `${speaker}说话` : '画面里没有人说话';
          addShot(number, { action, cast: visible, lines: [line] });
        }
      }
    }
    if (spoken.length === 0) addShot(number, { action: text.trim(), cast });
  }
  return {
    characters: people
      .filter((name) => paragraphs.some((text) => text.includes(name)))
      .map((name) => ({ name, aliases: [] })),
    props: [],
    scenes,
    withoutShot: [],
    notDialogue: [],
  };
}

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

/** 引号旁边最近的名字，多半是说话的人。找不到时留空，由主人选。 */
function nearestName(text: string, span: Span, names: string[]): string | null {
  const distances = names.map((name) => {
    const before = text.lastIndexOf(name, span.start);
    const after = text.indexOf(name, span.end);
    return Math.min(
      before === -1 ? Number.POSITIVE_INFINITY : span.start - before,
      after === -1 ? Number.POSITIVE_INFINITY : after - span.end,
    );
  });
  const nearest = Math.min(...distances);
  return Number.isFinite(nearest) ? (names[distances.indexOf(nearest)] ?? null) : null;
}
