import {
  applyRescript,
  planRescript,
  type RescriptInput,
  type RescriptShot,
  splitEpisodes,
} from '@green-fruit/shared';
import { describe, expect, test } from 'vitest';
import { createRandom, randomScript } from '../../../test/support/random.ts';
import {
  confirmedEpisode,
  decideAll,
  inputOf,
  mutate,
  toEpisode,
} from '../../../test/support/rescripts.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';

/** 每条种子换一份剧本，再随便改几处。 */
async function setUp(seed: number) {
  const random = createRandom(seed);
  const names = Object.values(SCRIPTS);
  const pick = () => (random.chance(0.6) ? random.pick(names) : randomScript(random));
  const paragraphsOf = (text: string) => splitEpisodes(text)[0]?.paragraphs ?? [];
  let old: string[] = [];
  while (old.length < 2) old = paragraphsOf(pick());
  const next = mutate(random, old, paragraphsOf(names[random.int(names.length)] ?? ''));
  return { random, old, next, state: await confirmedEpisode(old) };
}

const shotsOf = ({ episode }: RescriptInput) => episode.scenes.flatMap((scene) => scene.shots);
/** 一个镜头里主人看得到的内容。 */
const contentOf = ({ source, number, version, segmentId, ...content }: RescriptShot) => content;

const SEEDS = Array.from({ length: Number(process.env.SEEDS ?? 300) }, (_, index) => index + 1);

describe.each([SEEDS])('随便改剧本', (...seeds) => {
  test('每一处不同都列出来，不会悄悄跳过', async () => {
    for (const seed of seeds) {
      const { old, next, state } = await setUp(seed);
      const { changes, unaffected, rows } = planRescript(inputOf(state, old, next));
      const listed = [...changes.flatMap((one) => one.old), ...unaffected.map((one) => one.old)];
      const listedNext = [
        ...changes.flatMap((one) => one.next),
        ...unaffected.map((one) => one.next),
      ];
      expect(rows.flatMap((row) => row.next ?? [])).toEqual(next.map((_, index) => index + 1));
      expect(rows.flatMap((row) => row.old ?? []).sort((a, b) => a - b)).toEqual(
        old.map((_, index) => index + 1),
      );
      for (const row of rows.filter((one) => one.kind !== 'same' || one.moved)) {
        const isListed =
          (row.old !== null && listed.includes(row.old)) ||
          (row.next !== null && listedNext.includes(row.next));
        expect([seed, row, isListed]).toEqual([seed, row, true]);
      }
      expect([seed, new Set(changes.map((one) => one.key)).size]).toEqual([seed, changes.length]);
      expect([seed, changes.filter((one) => one.choices.length === 0)]).toEqual([seed, []]);
    }
  });

  test('没有动过的镜头一个字都不变，不管别处怎么决定', async () => {
    for (const seed of seeds) {
      const { random, old, next, state } = await setUp(seed);
      const input = inputOf(state, old, next);
      const { rows, changes } = planRescript(input);
      const kept = new Set(rows.flatMap((row) => (row.kind === 'same' ? (row.old ?? []) : [])));
      const reordered = new Set(
        changes.flatMap((one) => (one.kind === 'line_order' ? one.shotId : [])),
      );
      const decisions = decideAll(input, () => random.pick(['follow', 'keep', 'own'] as const));
      const after = toEpisode(applyRescript(input, decisions), state.known);
      const now = new Map(shotsOf(inputOf(after, next, next)).map((shot) => [shot.id, shot]));
      for (const shot of shotsOf(input)) {
        const isUntouched = shot.source?.paragraphs.every((one) => kept.has(one));
        if (!isUntouched || reordered.has(shot.id)) continue;
        expect([seed, contentOf(now.get(shot.id) as RescriptShot)]).toEqual([
          seed,
          contentOf(shot),
        ]);
      }
      // 换过之后再和同一份比，没有差异。
      const again = planRescript(inputOf(after, next, next));
      expect([seed, again.changes, again.unaffected]).toEqual([seed, [], []]);
    }
  });

  test('全部保持原样，这一集不变；再换回旧剧本，没有要决定的', async () => {
    for (const seed of seeds) {
      const { old, next, state } = await setUp(seed);
      const input = inputOf(state, old, next);
      const target = applyRescript(
        input,
        decideAll(input, () => 'keep'),
      );
      const after = toEpisode(target, state.known);
      const now = inputOf(after, next, old, target.omitted);
      expect([seed, shotsOf(now).map(contentOf)]).toEqual([seed, shotsOf(input).map(contentOf)]);
      // 标题挪动过、又没有跟着挪镜头的，可能要再问一次在哪一场：剧本里已经看不出来了。
      const open = planRescript(now).changes.filter(
        (one) =>
          one.preset === null &&
          !(one.kind === 'moved' && one.to && 'after' in one.to && one.to.after === null),
      );
      expect([seed, open]).toEqual([seed, []]);
      // 换回来之后，出处也和原来一样。有几段一字不差时，分不出是哪一段。
      if (new Set(next).size < next.length || new Set(old).size < old.length) continue;
      const back = toEpisode(
        applyRescript(
          now,
          decideAll(now, () => 'keep'),
        ),
        after.known,
      );
      expect([seed, shotsOf(inputOf(back, old, old)).map((shot) => shot.source)]).toEqual([
        seed,
        shotsOf(input).map((shot) => shot.source),
      ]);
    }
  });

  test('照新的改的台词，和新剧本里的一模一样', async () => {
    for (const seed of seeds) {
      const { old, next, state } = await setUp(seed);
      const input = inputOf(state, old, next);
      const target = applyRescript(
        input,
        decideAll(input, () => 'follow'),
      );
      const { changes } = planRescript(input);
      const changed = new Set(
        changes.flatMap((one) =>
          one.kind === 'line' && one.choices.includes('follow') ? one.lineId : [],
        ),
      );
      const lines = target.scenes.flatMap((scene) => scene.shots.flatMap((shot) => shot.lines));
      for (const { id, text, place } of lines) {
        if (!id || !changed.has(id) || !place) continue;
        const { paragraph, start, end } = place;
        expect([seed, text]).toEqual([seed, next[paragraph - 1]?.slice(start, end)]);
      }
      for (const id of changed) expect(lines.map((line) => line.id)).toContain(id);
    }
  });
});
