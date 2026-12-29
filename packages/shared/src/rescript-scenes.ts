import { sceneTimeOf } from './breakdown.ts';
import type { RescriptScene } from './rescript.ts';
import { readHeadingParts } from './scene-heading.ts';
import { hasWord, parseEpisodeHeading } from './script.ts';

/**
 * 按标题看，每个镜头照新剧本应该在哪一场。只比较新旧两份剧本里标题和镜头的先后，不管主人把镜头放在哪里；
 * 剧本里没有变的，主人放在哪里就在哪里。
 */

/** 像场次标题：有编号，或者写着时间和内外景。只用来提醒和先摆好，都要主人看过。 */
export function isHeading(text: string): boolean {
  if (text.trim().length > 60 || /[。！？!?；;“”"「」…]/.test(text)) return false;
  const { numbered, location, time, setting } = readHeadingParts(text);
  return (
    (numbered && location.length <= 20) || (location !== '' && time !== '' && setting !== null)
  );
}

/** 一个有出处的镜头，在新旧剧本的第几段。 */
export interface PlacedShot {
  shotId: string;
  scene: RescriptScene;
  /** 现在的剧本里已经没有这一段时为 null。 */
  old: number | null;
  next: number;
}
/** 标题后面是哪一场：已有的一场，还没有的一场（new），或者看不出来（null）。0 是第一个标题之前。 */
export type Home = RescriptScene | 'new' | null;

export interface SceneMap {
  /** 旧剧本里的标题，各是哪一场。没有做成场的为 null。 */
  oldHeadings: ReadonlyMap<number, RescriptScene | null>;
  /** 新剧本里的标题。 */
  homes: ReadonlyMap<number, Home>;
  /** 整个换掉的标题：场还在，新旧标题对不上。 */
  replaced: { scene: RescriptScene; old: number | null; next: number }[];
  /** 换了场的镜头，和新的那一场的标题在第几段。 */
  strays: { shot: PlacedShot; heading: number; from: number | null; home: RescriptScene | 'new' }[];
  /** 标题删掉了、又没有换成别的标题的场。 */
  homeless: ReadonlySet<string>;
  headingBefore: (next: number) => number;
  /** 旧剧本里，这几段是不是在同一个标题后面。 */
  wasTogether: (old: readonly number[]) => boolean;
}

interface Input {
  old: readonly string[];
  next: readonly string[];
  scenes: readonly RescriptScene[];
  /** 旧的第几段做成了哪一场的镜头。 */
  filmed: ReadonlyMap<number, RescriptScene>;
  /** 每个有出处的镜头，旧的第一段。 */
  firstOf: ReadonlyMap<string, number>;
  placed: readonly PlacedShot[];
  /** 新的第几段有镜头照着。 */
  isFilmed: (next: number) => boolean;
  nextOf: (old: number) => number | null;
}

export function mapScenes(input: Input): SceneMap {
  const { old, next, scenes, filmed, firstOf, placed, nextOf } = input;
  const heads = readOldHeadings(input);
  const oldOf = new Map(
    [...heads].flatMap((head) => {
      const to = nextOf(head);
      return to === null ? [] : [[to, head] as const];
    }),
  );
  const isNewHeading = (number: number) => {
    const text = next[number - 1] ?? '';
    const from = oldOf.get(number);
    if (from !== undefined && !isHeading(old[from - 1] ?? '')) return true;
    return isHeading(text) && !input.isFilmed(number);
  };
  const newHeads = next.flatMap((_, index) => (isNewHeading(index + 1) ? index + 1 : []));
  const beforeOld = lastBefore(old.length, heads);
  const headingBefore = lastBefore(next.length, new Set(newHeads));

  // ---- 旧的每个标题是哪一场 ----

  const sourced = new Map<string, number>();
  const members = new Map<number, Map<RescriptScene, number>>();
  for (const scene of scenes) {
    for (const shot of scene.shots) {
      const first = firstOf.get(shot.id);
      if (first === undefined) continue;
      sourced.set(scene.id, (sourced.get(scene.id) ?? 0) + 1);
      const head = beforeOld(first);
      const own = members.get(head) ?? new Map<RescriptScene, number>();
      members.set(head, own.set(scene, (own.get(scene) ?? 0) + 1));
    }
  }
  // 空的场，和镜头都没有照着剧本挪的场：里面的镜头现在在别的标题后面，按地点认出它自己的标题。
  const spare = scenes.filter((scene) =>
    [...members].every(
      ([head, own]) => !own.has(scene) || likenessOf(old[head - 1] ?? '', scene) === 0,
    ),
  );
  const taken = new Set<RescriptScene>();
  const oldHeadings = new Map<number, RescriptScene | null>();
  for (const head of [0, ...heads]) {
    const words = head === 0 ? null : (old[head - 1] ?? '');
    const own = members.get(head) ?? new Map<RescriptScene, number>();
    let best: RescriptScene | null = null;
    let most = 0;
    for (const scene of [...own.keys(), ...(words === null ? [] : spare)]) {
      const count = own.get(scene) ?? 0;
      const likeness = words === null ? 0 : likenessOf(words, scene);
      if (count === 0 && (likeness < 2 || taken.has(scene))) continue;
      const score = likeness * 1000 + count + count / (sourced.get(scene.id) ?? 1);
      if (score > most) [best, most] = [scene, score];
    }
    if (best && likenessOf(words ?? '', best) > 0) taken.add(best);
    oldHeadings.set(head, best);
  }

  // ---- 新的每个标题是哪一场 ----

  const homes = new Map<number, Home>();
  const replaced: SceneMap['replaced'] = [];
  const isGone = (head: number) => {
    const to = nextOf(head);
    return head > 0 && (to === null || !newHeads.includes(to));
  };
  const claimed = new Set<string>();
  const inside = Map.groupBy(placed, (shot) => headingBefore(shot.next));
  /** 又回来了的标题，和这一场写的一模一样。 */
  const isReturned = (scene: RescriptScene) =>
    newHeads.some(
      (head) =>
        !oldOf.has(head) &&
        likenessOf(next[head - 1] ?? '', scene) === 2 &&
        inside.get(head)?.some((shot) => shot.scene === scene),
    );
  for (const head of newHeads) {
    const from = oldOf.get(head);
    if (from === undefined) continue;
    const scene = oldHeadings.get(from) ?? null;
    const isOther = scene && likenessOf(next[head - 1] ?? '', scene) === 0 && isReturned(scene);
    homes.set(head, scene && !isOther ? scene : 'new');
    if (scene && !isOther) claimed.add(scene.id);
  }
  const spread = Map.groupBy(placed, (shot) => shot.scene.id);
  for (const head of newHeads) {
    if (homes.has(head) && homes.get(head) !== 'new') continue;
    const words = next[head - 1] ?? '';
    const own = inside.get(head) ?? [];
    const isFree = (scene: RescriptScene) => !claimed.has(scene.id);
    const candidates = [...new Set(own.map((shot) => shot.scene))].filter(isFree);
    const isWhole = (scene: RescriptScene) =>
      own.length > 0 &&
      own.every((shot) => shot.scene === scene) &&
      spread.get(scene.id)?.length === own.length;
    const found =
      candidates.find((scene) => likenessOf(words, scene) > 0) ??
      spare.find((scene) => isFree(scene) && likenessOf(words, scene) === 2) ??
      candidates.find(isWhole);
    if (!found) {
      homes.set(head, 'new');
      continue;
    }
    claimed.add(found.id);
    homes.set(head, found);
    const from = [...heads].find((one) => isGone(one) && oldHeadings.get(one) === found);
    replaced.push({ scene: found, old: from ?? null, next: head });
  }
  // 第一个标题删掉之后，前面的镜头留在原来的场，后面的跟着它。
  const [first] = [...(inside.get(0) ?? [])].sort((a, b) => a.next - b.next);
  const isLeft = first && first.old !== null && isGone(beforeOld(first.old));
  homes.set(0, oldHeadings.get(0) ?? (isLeft ? first.scene : null));

  // ---- 换了场的镜头 ----

  const linked = new Map(replaced.map((one) => [one.old, one.next]));
  const headAfter = (head: number) => {
    if (head === 0) return 0;
    return linked.get(head) ?? (isGone(head) ? null : nextOf(head));
  };
  const strays = placed.flatMap((shot): SceneMap['strays'] => {
    const heading = headingBefore(shot.next);
    const from = shot.old === null ? null : beforeOld(shot.old);
    if (from !== null && headAfter(from) === heading) return [];
    const home = homes.get(heading) ?? null;
    if (home === null || home === shot.scene) return [];
    // 镜头本来就在写着这个地点和时间的场里：以前删掉又回来了，或者有两个一样的标题，认错了一个。
    const words = next[heading - 1] ?? '';
    const isThere = likenessOf(words, shot.scene) === 2;
    // 改过的标题不算：它就是要把那一场改成这样。
    const isKept = words === old[(oldOf.get(heading) ?? 0) - 1];
    const isMistaken = home !== 'new' && isKept && likenessOf(words, home) < 2;
    if (isThere && (isMistaken || (home === 'new' && from === null))) return [];
    return [{ shot, heading, from, home }];
  });
  const homeless = new Set(
    [...oldHeadings].flatMap(([head, scene]) =>
      scene && isGone(head) && !claimed.has(scene.id) && scene !== homes.get(0) ? scene.id : [],
    ),
  );
  const wasTogether = (numbers: readonly number[]) => new Set(numbers.map(beforeOld)).size <= 1;
  return { oldHeadings, homes, replaced, strays, homeless, headingBefore, wasTogether };

  /** 旧剧本里的标题。认不出写法、但是正好在两场之间的一段，也算。 */
  function readOldHeadings({ old: texts }: Input): Set<number> {
    const found = new Set(
      texts.flatMap((text, index) => (!filmed.has(index + 1) && isHeading(text) ? index + 1 : [])),
    );
    // 每一场都有认得出的标题时，不用再猜。
    if (found.size >= new Set(filmed.values()).size) return found;
    const numbers = [...filmed.keys()].sort((a, b) => a - b);
    const ends = new Map<RescriptScene, number>();
    for (const number of numbers) ends.set(filmed.get(number) as RescriptScene, number);
    const started = new Set<RescriptScene>();
    for (const [index, number] of numbers.entries()) {
      const scene = filmed.get(number) as RescriptScene;
      const last = numbers[index - 1];
      const previous = last === undefined ? undefined : filmed.get(last);
      const isStart = previous && previous !== scene && !started.has(scene);
      started.add(scene);
      if (last === undefined || !isStart || ends.get(previous) !== last) continue;
      const between = Array.from({ length: number - last - 1 }, (_, at) => last + 1 + at);
      if (between.some((one) => found.has(one))) continue;
      const own = between.findLast((one) => {
        const text = texts[one - 1] ?? '';
        const isShort = text.length <= 60 && !/[。！？!?；;“”"「」…]/.test(text);
        return hasWord(text) && isShort && !parseEpisodeHeading(text);
      });
      if (own !== undefined) found.add(own);
    }
    return new Set([...found].sort((a, b) => a - b));
  }
}

/** 标题写的是不是这一场：地点一样，时间也一样的更像。 */
function likenessOf(heading: string, scene: RescriptScene): number {
  const parts = readHeadingParts(heading);
  if (parts.location === '' || parts.location !== scene.location) return 0;
  return sceneTimeOf(parts) === scene.time ? 2 : 1;
}

/** 第 n 段在哪个标题后面。标题自己也算。 */
function lastBefore(length: number, heads: ReadonlySet<number>): (number: number) => number {
  const found: number[] = [0];
  for (let number = 1; number <= length; number += 1) {
    found.push(heads.has(number) ? number : (found[number - 1] ?? 0));
  }
  return (number) => found[number] ?? 0;
}
