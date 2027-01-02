import {
  barAt,
  type CutShot,
  type CutShotInput,
  describeSpan,
  draftStarts,
  newShotContentSchema,
  removedFrom,
  SHOT_SIZES,
  type SongCut,
  type SongCutSaved,
  type SongTiming,
  sectionsOf,
  singingProblem,
  spansOf,
  sungIn,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import type { UndoDraft } from '../undo.ts';
import { cut, type Tool, type ToolAnswer, writeTool } from './tool.ts';

/* MV 照歌切，见 ADR 0039。规则和网页同一份，写在 packages/shared 的 song-cut.ts。 */

const at = z.number().min(0);
const shotSchema = z.strictObject({
  at,
  number: z.int().optional().describe('留着已有的镜头'),
  action: newShotContentSchema.shape.action,
  size: z.enum(SHOT_SIZES).nullish(),
  singer: z.uuid().nullish().describe('characterId，不唱填 null'),
  locationId: z.uuid().optional(),
  cast: newShotContentSchema.shape.cast,
});
type GivenShot = z.output<typeof shotSchema>;

export const mvTools: Tool[] = [
  writeTool({
    name: 'cut_song',
    title: '照歌切',
    description:
      'MV 的镜头：at 是从歌里第几秒开始，到下一个开始为止。只填 episodeId 是看段落、每句几时唱、小节线和现在的镜头。shots 交一整版，第一个 at 是 0，每个至少 1 秒，唱的最多 14.7 秒，没写进来的镜头会删掉；moves 只挪几个。唱哪几句由切点算。先读 references/mv.md。',
    input: z.strictObject({
      episodeId: z.uuid(),
      version: z.int().optional().describe('读到的，改时必填'),
      shots: z.array(shotSchema).min(1).optional(),
      moves: z
        .array(z.strictObject({ number: z.int(), at, singer: z.uuid().nullish() }))
        .min(1)
        .optional(),
    }),
    destructive: true,
    run: async ({ call, quote }, { episodeId, version, shots, moves }) => {
      const url = `/api/episodes/${episodeId}/song-cut`;
      const now = await call<SongCut>('GET', url);
      if (!shots && !moves) return { ...describe(now), activity: null };
      if (shots && moves) throw invalid('shots 和 moves 一次只写一样');
      if (version === undefined) throw invalid('改切点要填 version，先只填 episodeId 看一次');
      if (!now.song) throw new ApiError(409, 'not_ready', NO_SONG);
      const wanted = shots ? wholeCut(now, shots) : movedCut(now, moves ?? []);
      requireSingable(now, wanted);
      const gone = now.shots.filter(({ id }) => !wanted.some((one) => one.id === id));
      const filmed = gone.filter(({ videos, isBusy }) => videos > 0 || isBusy);
      if (filmed.length > 0 && !quote.trim()) {
        const numbers = filmed.map(({ number }) => number).join('、');
        const message = `镜头 ${numbers} 已经拍过，这一版里没有它，会去掉。留着就写上 number；真的不要，先问主人，再把他的原话填进 owner_words`;
        throw new ApiError(403, 'forbidden', message);
      }
      const saved = await call<SongCutSaved>('POST', url, {
        ...{ version, saveId: crypto.randomUUID(), musicId: now.song.musicId, shots: wanted },
        removes: removedFrom(now.shots, wanted),
      });
      const { text, data } = describe(saved);
      const count = saved.shots.length;
      return {
        text: `切好了，一共 ${count} 个镜头。${describeGone(gone)}${text}`,
        data,
        activity: {
          workId: saved.work.id,
          episodeId,
          summary: shots
            ? `照歌切了一版：${count} 个镜头${gone.length > 0 ? `，去掉了原来的镜头 ${gone.map(({ number }) => number).join('、')}` : ''}`
            : `挪了 ${moves?.length} 个镜头的切点`,
          target: { page: 'cut', episodeId },
          undo: [undoOf(now, saved)],
        },
      };
    },
  }),
];

/** 去掉了原来的哪几个，写过画面的另外说：他可能自己写的，要知道。 */
function describeGone(gone: readonly CutShot[]): string {
  if (gone.length === 0) return '';
  const numbers = (list: readonly CutShot[]) => list.map(({ number }) => number).join('、');
  const written = gone.filter(({ action }) => action !== '');
  return `去掉了原来的镜头 ${numbers(gone)}${written.length > 0 ? `，其中镜头 ${numbers(written)} 写过画面，告诉主人，他能在活动记录里改回去` : ''}。`;
}

const invalid = (message: string) => new ApiError(400, 'invalid_input', message);
const NO_SONG = '还没有选歌。先用 make_music 出几首，主人选了再切；上传的由主人在网页上选';

/** 换回原来那一版。这一步新加的镜头，主人之后动过就不能再删。 */
export const undoOf = (before: SongCut, saved: SongCutSaved): UndoDraft => ({
  kind: 'cut',
  episodeId: saved.episodeId,
  saveId: saved.saveId,
  before: saved.before,
  beforeSaveId: before.saveId,
  created: saved.shots
    .filter(({ id }) => !before.shots.some((one) => one.id === id))
    .map(({ id }) => id),
});

function shotOf({ shots }: SongCut, number: number): CutShot {
  const own = shots.find((one) => one.number === number);
  if (!own) throw invalid(`没有镜头 ${number}。再看一次现在有哪几个`);
  return own;
}
const toMs = (seconds: number) => Math.round(seconds * 1000);

function wholeCut(now: SongCut, shots: readonly GivenShot[]): CutShotInput[] {
  return shots.map(({ at: startAt, number, singer, locationId, ...content }) => {
    const startMs = toMs(startAt);
    if (number === undefined) {
      const { size = null, ...rest } = content;
      return {
        ...{ id: crypto.randomUUID(), startMs, singerId: singer ?? null },
        ...{ locationId: locationId ?? null, content: { ...rest, size } },
      };
    }
    if (Object.values(content).some((one) => one !== undefined)) {
      throw invalid(`镜头 ${number} 已经有了，改画面、景别和出场的人用 edit_shot`);
    }
    const own = shotOf(now, number);
    return {
      ...{ id: own.id, startMs },
      singerId: singer === undefined ? own.singerId : singer,
      locationId: locationId ?? own.locationId,
    };
  });
}

function movedCut(
  now: SongCut,
  moves: readonly { number: number; at: number; singer?: string | null | undefined }[],
): CutShotInput[] {
  const wanted = new Map(moves.map((one) => [shotOf(now, one.number).id, one]));
  return now.shots.map(({ id, startMs, singerId, locationId }) => {
    const own = wanted.get(id);
    return {
      ...{ id, locationId, startMs: own ? toMs(own.at) : startMs },
      singerId: own?.singer === undefined ? singerId : own.singer,
    };
  });
}

/** 唱得太长的，网页上只提醒；agent 交的退回去。 */
function requireSingable({ song, shots }: SongCut, wanted: readonly CutShotInput[]) {
  const spans = spansOf(
    wanted.map(({ startMs }) => startMs),
    song?.durationMs ?? 0,
  );
  const problems = wanted.flatMap(({ id, singerId }, index) => {
    const problem = singingProblem({
      ...(spans[index] as { startMs: number; endMs: number }),
      singerId,
    });
    const number = shots.find((one) => one.id === id)?.number;
    return problem ? `${number ? `镜头 ${number}` : `第 ${index + 1} 个`}${problem}` : [];
  });
  if (problems.length > 0) throw invalid(`没有改。${problems.join('；')}`);
}

const inSeconds = (ms: number) => Math.round(ms) / 1000;

function describe(now: SongCut): Pick<ToolAnswer, 'text' | 'data'> {
  const { song, shots, version } = now;
  if (!song) return { text: `${NO_SONG}。`, data: { version, song: null } };
  const { timing } = song;
  if (!timing) {
    return {
      text: '这首歌还没有对过歌词，不知道哪里在唱什么，还不能切。用 make_music 的 times 去对，机器没有开就提醒主人开。',
      data: { version, song: { musicId: song.musicId, name: song.name } },
    };
  }
  const notes = shots.flatMap((shot) => {
    const { tone, text } = describeSpan(shot, timing, now.seconds);
    return tone === 'warning' ? [`镜头 ${shot.number}${text}`] : [];
  });
  const sung = shots.filter(({ singerId }) => singerId).length;
  const text =
    shots.length === 0
      ? '还没有切。draft 是程序照每句开头和小节线算的，可以照它改了再交；拍什么、谁在唱由你写。'
      : `唱的 ${sung} 个，不唱的 ${shots.length - sung} 个。${notes.length > 0 ? `留意：${notes.slice(0, 8).join('')}` : '都没有切断字。'}主人在“照歌切”里能对着波形听。`;
  return {
    text,
    data: {
      version,
      song: {
        ...{ musicId: song.musicId, name: song.name, seconds: inSeconds(song.durationMs) },
        bpm: timing.bpm,
        sections: sectionsOf(timing).map(({ label, startMs, endMs }) => ({
          ...{ label, from: inSeconds(startMs), to: inSeconds(endMs) },
        })),
        lines: timing.lines.map(({ text: words, startMs, endMs }) => [
          ...[inSeconds(startMs), inSeconds(endMs), cut(words, 60)],
        ]),
        bars: timing.downbeats.map(inSeconds),
      },
      ...(shots.length === 0
        ? { draft: draftStarts(timing).map(inSeconds) }
        : { shots: shots.map((shot) => describeShot(now, shot, timing)) }),
      singers: now.characters.map(({ id, name }) => ({ characterId: id, name })),
      locations: now.locations.map(({ id, name }) => ({ locationId: id, name })),
    },
  };
}

const describeShot = ({ characters, locations }: SongCut, shot: CutShot, timing: SongTiming) => ({
  ...{ number: shot.number, shotId: shot.id, at: inSeconds(shot.startMs) },
  seconds: inSeconds(shot.endMs - shot.startMs),
  bar: barAt(timing.downbeats, shot.startMs),
  ...(shot.singerId
    ? { singer: characters.find(({ id }) => id === shot.singerId)?.name ?? shot.singerId }
    : {}),
  hears: sungIn(shot, timing)
    .map(({ text }) => text)
    .join('／'),
  ...{ size: shot.size, action: cut(shot.action, 80) },
  location: locations.find(({ id }) => id === shot.locationId)?.name,
  ...(shot.videos > 0 ? { videos: shot.videos } : {}),
});

/** 选用的那首就是这支 MV 的歌，不用再放进成片。漫剧没有这一步，返回 null。 */
export async function setMvSong(
  call: Call,
  workId: string,
  musicId: string,
): Promise<{ text: string; episodeId: string; undo: UndoDraft[] } | null> {
  const { work, episodes } = await call<{
    work: { kind: string };
    episodes: { id: string }[];
  }>('GET', `/api/works/${workId}/summary`);
  const episodeId = episodes[0]?.id;
  if (work.kind !== 'mv' || !episodeId) return null;
  const before = await call<SongCut>('GET', `/api/episodes/${episodeId}/song-cut`);
  const saved = await call<SongCutSaved>('POST', `/api/episodes/${episodeId}/song`, {
    ...{ musicId, saveId: crypto.randomUUID(), replaces: before.song?.musicId ?? null },
  });
  const next = saved.song?.timing
    ? '接着用 cut_song 照歌切镜头。'
    : '还没有每句的时间，用 make_music 的 times 去对，对好再切。';
  return {
    episodeId,
    text: `这支 MV 就用这首了。${before.shots.length > 0 ? '原来的切点跟着歌词挪过来了，用 cut_song 再看一遍。' : next}`,
    undo: before.song && before.shots.length > 0 ? [undoOf(before, saved)] : [],
  };
}
