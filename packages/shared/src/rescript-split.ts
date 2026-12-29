import type { SegmentLimits } from './breakdown.ts';
import {
  type BreakdownContent,
  comparePlaces,
  type DraftCharacter,
  type DraftShot,
  lineText,
  sceneTimeOf,
} from './breakdown.ts';
import {
  type BreakdownIssue,
  checkBreakdown,
  type KnownSettings,
  matchKnown,
} from './breakdown-check.ts';
import type { AddedChange, CharacterRef, OwnShot } from './rescript.ts';
import { isHeading } from './rescript-scenes.ts';
import type { SplitProposal } from './rescript-views.ts';
import { readSource, type ScriptSource } from './script.ts';

/** 不用再问的：换剧本时已经有别的办法处理，或者和这几段没有关系。 */
const HIDDEN: ReadonlySet<BreakdownIssue['code']> = new Set([
  'no_location',
  'no_speaker',
  'uncovered',
]);

/**
 * 把模型只拆这几段得到的拆分稿，变成一处一处的新镜头。content 里的第 n 段是整集的第 paragraphs[n - 1]
 * 段。已有的角色按称呼对上，新出现的先记下称呼，由主人决定是谁。
 */
export function proposeShots(
  {
    content,
    paragraphs,
    text,
    known,
    limits,
  }: {
    content: BreakdownContent;
    paragraphs: readonly number[];
    /** 整集的原文。 */
    text: readonly string[];
    known: KnownSettings;
    limits: SegmentLimits;
  },
  change: Pick<AddedChange, 'next' | 'place' | 'draft'>,
): SplitProposal | null {
  const isInside = (number: number) => change.next.includes(paragraphs[number - 1] ?? 0);
  if (!change.next.every((one) => paragraphs.includes(one))) return null;
  const source = readSource(paragraphs.map((number) => text[number - 1] ?? ''));
  const people = new Map(content.characters.map((one) => [one.id, toRef(one, known)]));

  const headings = new Set([
    ...content.withoutShot.flatMap(({ paragraph, why }) => (why === 'heading' ? paragraph : [])),
    ...source.paragraphs.flatMap((one, index) => (isHeading(one) ? index + 1 : [])),
  ]);
  const groups: SplitProposal['shots']['groups'] = [];
  const used = new Set<number>();
  for (const scene of content.scenes) {
    const shots = scene.shots.filter((shot) => isInside(shot.paragraphs[0] ?? 0));
    const [first] = shots;
    if (!first) continue;
    const at = first.paragraphs[0] ?? 0;
    // 前面有标题的才是新的一场，否则接在原来的场里。
    const isNew =
      groups.length > 0 ||
      change.place === null ||
      [...headings].some((heading) => heading < at && isInside(heading));
    groups.push({
      scene: isNew ? { location: scene.location, time: sceneTimeOf(scene) } : null,
      shots: shots.map((shot) => {
        const own = shot.paragraphs.filter(isInside);
        for (const one of own) used.add(paragraphs[one - 1] ?? 0);
        return toOwnShot(
          source,
          shot,
          people,
          own.map((one) => paragraphs[one - 1] ?? 0),
        );
      }),
    });
  }
  // 最后一个标题后面只有挪进来的镜头，模型没有拆到，照程序摆好的留着这一场。
  const last = change.draft.groups.at(-1);
  if (last?.scene && last.shots.length === 0) groups.push(last);
  const omitted = [...content.withoutShot.map((one) => one.paragraph), ...content.skipped];
  const skipped = omitted
    .filter(isInside)
    .map((one) => paragraphs[one - 1] ?? 0)
    .filter((one) => !used.has(one));
  const notes = checkBreakdown({ source, content, known, limits })
    .filter(({ code, paragraphs: at }) => !HIDDEN.has(code) && at.some(isInside))
    .map(({ title, detail }) => (detail ? `${title}${detail}` : title));
  return {
    shots: { place: change.place, skipped: [...new Set(skipped)].sort((a, b) => a - b), groups },
    notes: [...new Set(notes)],
  };
}

function toRef(character: DraftCharacter, known: KnownSettings): CharacterRef {
  const [match] = matchKnown(known, character);
  return match ? { id: match.id } : { name: character.name };
}

/** 不知道是谁说的，称呼留空，主人填了才能确认。 */
const NOBODY: CharacterRef = { name: '' };

function toOwnShot(
  source: ScriptSource,
  shot: DraftShot,
  people: ReadonlyMap<string, CharacterRef>,
  paragraphs: number[],
): OwnShot {
  const cast = new Map(
    shot.cast.flatMap((id) => {
      const person = people.get(id);
      return person ? [[JSON.stringify(person), person] as const] : [];
    }),
  );
  return {
    paragraphs,
    durationMs: shot.durationMs,
    size: shot.size,
    cameraMove: shot.cameraMove,
    action: shot.action,
    cast: [...cast.values()],
    lines: [...shot.lines].sort(comparePlaces).map((line) => ({
      character: people.get(line.characterId ?? '') ?? NOBODY,
      text: lineText(source, line),
      tone: line.tone,
      offscreen: line.offscreen,
    })),
    isRewritten: false,
  };
}
