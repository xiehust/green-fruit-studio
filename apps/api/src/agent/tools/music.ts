import { setTimeout as sleep } from 'node:timers/promises';
import {
  ACTIVE_STATUSES,
  describeDoubts,
  describeStall,
  findDoubts,
  jobStatusLabel,
  type LibraryMusic,
  MUSIC_COUNT,
  MUSIC_MAKES_LABELS,
  type Music,
  type MusicMakes,
  type MusicModelOption,
  type MusicPiece,
  type MusicStudio,
  type SongTiming,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import { setMvSong } from './mv.ts';
import {
  type Activity,
  cut,
  fromSchema,
  pageOf,
  readTool,
  type Tool,
  type ToolAnswer,
  type ToolContext,
  writeTool,
} from './tool.ts';

/** 等结果时，隔多久看一次。 */
const CHECK_EVERY_MS = 1000;
/** 候选最多列这么多首，新的在前；以前的主人在网页上还看得到。 */
const PIECES_SHOWN = 12;

const readStudio = (call: Call, workId: string) =>
  call<MusicStudio>('GET', `/api/works/${workId}/music`);
const unitOf = (makes: MusicMakes) => (makes === 'song' ? '首' : '段');

export const musicTools: Tool[] = [
  readTool({
    name: 'read_music',
    title: '看音乐',
    description:
      '看歌和配乐：出好的几首里哪些字可能没唱准，已有的是哪些。等结果填 waitSeconds。一首歌每句几时唱，填 musicId。',
    input: z.strictObject({
      workId: z.uuid(),
      musicId: z.uuid().optional(),
      from: fromSchema,
      waitSeconds: z.int().min(0).max(50).default(0),
    }),
    run: async ({ call }, { workId, musicId, from, waitSeconds }) => {
      const deadline = Date.now() + waitSeconds * 1000;
      let studio = await readStudio(call, workId);
      while (isMaking(studio) && Date.now() < deadline) {
        await sleep(CHECK_EVERY_MS);
        studio = await readStudio(call, workId);
      }
      if (musicId) return describeSong(studio, musicId, from);
      const { models, musics } = studio;
      const pieces = studio.pieces
        .filter(({ job }) => job.status !== 'cancelled')
        .slice(0, PIECES_SHOWN);
      return {
        text: describeStudio(studio, pieces),
        data: {
          models: models.map(describeModel),
          pieces: pieces.map(describePiece),
          musics: musics.map(describeMusic),
        },
      };
    },
  }),

  writeTool({
    name: 'make_music',
    title: '出歌和配乐',
    description:
      'do：song 照歌词出歌，词先整首给主人看，他说用这版才行；score 出无人声的配乐；choose（jobId、number，已有的填 musicId）选用主人点名的，MV 就用它，剧集再用 edit_final 放进成片；times（musicId）给歌对每句的时间、分出人声。你听不到，别说哪首好听。不收费，用 read_music 等。',
    input: z.strictObject({
      workId: z.uuid(),
      do: z.enum(['song', 'score', 'choose', 'times']),
      name: z.string().optional().describe('不会唱出来'),
      lyrics: z
        .string()
        .optional()
        .describe('song、times 才填。[主歌] [导歌] [副歌] [桥段] [尾奏] 单独一行，一行一句'),
      style: z.string().optional().describe('英文：曲风、嗓音、乐器、情绪、BPM'),
      seconds: z.int().optional().describe('score，5 到 380'),
      count: z.int().default(MUSIC_COUNT.usual).describe('最多 6'),
      jobId: z.uuid().optional(),
      number: z.int().optional(),
      musicId: z.uuid().optional(),
    }),
    needsQuote: true,
    run: async (context, { do: what, ...input }) => {
      if (what === 'choose') return choose(context, input);
      return what === 'times' ? listen(context, input) : make(context, what, input);
    },
  }),
];

interface Given {
  workId: string;
  name?: string | undefined;
  lyrics?: string | undefined;
  style?: string | undefined;
  seconds?: number | undefined;
  count: number;
  jobId?: string | undefined;
  number?: number | undefined;
  musicId?: string | undefined;
}
type Done = Promise<ToolAnswer & { activity: Activity }>;
const missing = (what: string) => new ApiError(400, 'invalid_input', `还要填 ${what}`);

async function make(
  { call, activityId }: ToolContext,
  makes: MusicMakes,
  { workId, name, lyrics, style, seconds, count }: Given,
): Done {
  if (!name || !style) throw missing('name 和 style');
  if (makes === 'score' && seconds === undefined) throw missing('seconds');
  const { models } = await readStudio(call, workId);
  const model = requireModel(models, makes);
  const studio = await call<MusicStudio>('POST', `/api/works/${workId}/music/pieces`, {
    // 用这一步的编号，断线再来也不会多出几首。
    ...{ requestId: activityId, makes, model: model.id, cents: model.cents, name, count },
    ...(makes === 'song' ? { lyrics: lyrics ?? '', style } : { description: style, seconds }),
  });
  const made = studio.pieces.filter(({ job }) => job.requestId === activityId);
  const what = `${count} ${unitOf(makes)}${MUSIC_MAKES_LABELS[makes]}`;
  return {
    text: `提交了${what}，用主人自己的机器，不收费。一首一首地做，${makes === 'song' ? '每首两三分钟' : '每段十几秒'}，用 read_music 等。`,
    data: { jobIds: made.map(({ job }) => job.id) },
    activity: {
      workId,
      summary: `提交了${what}“${cut(name, 40)}”（用自己的机器，没有花钱）`,
      target: { page: 'music', workId },
    },
  };
}

async function listen({ call, activityId }: ToolContext, { workId, musicId, lyrics }: Given): Done {
  if (!musicId) throw missing('musicId');
  const music = requireMusic(await readStudio(call, workId), musicId);
  await call('POST', `/api/musics/${musicId}/parts`, {
    requestId: activityId,
    ...(lyrics === undefined ? {} : { lyrics }),
  });
  return {
    text: '开始对了，一首要一两分钟，用 read_music 等。',
    activity: {
      workId,
      summary: `给“${cut(music.name, 40)}”对歌词、分人声（用自己的机器，没有花钱）`,
      target: { page: 'music', workId },
    },
  };
}

async function choose({ call }: ToolContext, { workId, jobId, number, musicId }: Given): Done {
  if (musicId && !jobId) {
    const { name } = requireMusic(await readStudio(call, workId), musicId);
    const used = await setMvSong(call, workId, musicId);
    if (!used) throw new ApiError(409, 'not_ready', '已经在音乐里了，用 edit_final 放进成片');
    return {
      text: used.text,
      activity: {
        ...{ workId, episodeId: used.episodeId, undo: used.undo },
        summary: `这支 MV 用“${cut(name, 40)}”`,
        target: { page: 'music', workId },
      },
    };
  }
  if (!jobId || number === undefined) throw missing('jobId 和 number');
  const { pieces } = await readStudio(call, workId);
  const piece = pieces.find(({ job }) => job.id === jobId);
  if (!piece) throw new ApiError(404, 'not_found', '没有这一首，先用 read_music 再看一次');
  if (piece.number !== number) {
    const message = `这一首是 ${piece.number} 号，不是 ${number} 号。再看一次主人说的是哪一首`;
    throw new ApiError(400, 'invalid_input', message);
  }
  const music = await call<Music>('POST', `/api/works/${workId}/music/choices`, { jobId });
  const used = piece.makes === 'song' ? await setMvSong(call, workId, music.id) : null;
  return {
    text:
      used?.text ??
      '放进这部作品的音乐了，别的几首都还在。要放进成片，用 edit_final 的 music.musicId。',
    data: { musicId: music.id, seconds: music.durationMs / 1000 },
    activity: {
      workId,
      ...(used ? { episodeId: used.episodeId, undo: used.undo } : {}),
      summary: `选用了${MUSIC_MAKES_LABELS[piece.makes]}“${cut(piece.name, 40)}”的 ${number} 号`,
      target: { page: 'music', workId },
    },
  };
}

const isMaking = ({ pieces, musics }: MusicStudio) =>
  [...pieces.map(({ job }) => job), ...musics.flatMap(({ partsJob }) => partsJob ?? [])].some(
    // 机器没开的等不到，马上告诉主人。
    ({ status, stall }) => ACTIVE_STATUSES.includes(status) && stall === null,
  );

function requireModel(models: readonly MusicModelOption[], makes: MusicMakes): MusicModelOption {
  const model = models.find((one) => one.makes === makes);
  if (model && !model.problem) return model;
  const why = model?.problem ?? `没有能做${MUSIC_MAKES_LABELS[makes]}的模型`;
  throw new ApiError(409, 'not_ready', `${why}。这一步只能由主人在网页的“模型”页做`);
}

function requireMusic({ musics }: MusicStudio, musicId: string): LibraryMusic {
  const music = musics.find(({ id }) => id === musicId);
  if (!music) throw new ApiError(404, 'not_found', '这部作品里没有这段音乐，可能已经删掉了');
  return music;
}

const describeModel = ({ makes, label, free, problem }: MusicModelOption) => ({
  ...{ makes, label, free },
  ...(problem ? { problem } : {}),
});

/** 哪几句可能没有唱准。没有可疑的不写。 */
const doubtsOf = (timing: SongTiming) => {
  const doubts = findDoubts(timing);
  return timing.lines.flatMap(({ text }, index) => {
    const note = doubts[index]?.note;
    return note ? [`${cut(text, 40)}：可能${cut(note, 80)}`] : [];
  });
};

function describePiece({
  job,
  makes,
  number,
  name,
  timing,
  timingProblem,
  notes,
  musicId,
}: MusicPiece) {
  return {
    ...{ jobId: job.id, batchId: job.requestId, makes, number, name: cut(name, 40) },
    state: job.stall ? describeStall(job.stall) : jobStatusLabel(job),
    ...(job.result ? { seconds: job.result.durationMs / 1000 } : {}),
    ...(job.status !== 'succeeded' && job.problem ? { problem: cut(job.problem, 200) } : {}),
    ...(timing
      ? {
          ...(timing.bpm ? { bpm: timing.bpm } : {}),
          singsFrom: (timing.lines[0]?.startMs ?? 0) / 1000,
          unsure: doubtsOf(timing),
        }
      : {}),
    ...(timingProblem ? { noTimes: timingProblem } : {}),
    ...(notes ? { notes } : {}),
    ...(musicId ? { musicId } : {}),
  };
}

const describeMusic = ({
  id,
  name,
  durationMs,
  jobId,
  timing,
  parts,
  partsJob,
  usedBy,
}: LibraryMusic) => ({
  ...{ musicId: id, name: cut(name, 40), seconds: durationMs / 1000 },
  from: jobId ? '在 studio 里出的' : '主人给的',
  hasTimes: timing !== null,
  hasVocals: parts !== null,
  ...(partsJob
    ? {
        listening: partsJob.stall ? describeStall(partsJob.stall) : jobStatusLabel(partsJob),
        ...(partsJob.problem ? { problem: cut(partsJob.problem, 200) } : {}),
      }
    : {}),
  ...(usedBy.length > 0 ? { usedBy: usedBy.map(({ number }) => `第 ${number} 集`) } : {}),
});

function describeStudio({ models }: MusicStudio, pieces: readonly MusicPiece[]): string {
  const active = pieces.filter(({ job }) => ACTIVE_STATUSES.includes(job.status));
  const off = active.filter(({ job }) => job.stall !== null);
  const isReady = pieces.some(({ job, musicId }) => job.status === 'succeeded' && !musicId);
  const missing = models.filter(({ problem }) => problem !== null);
  return [
    missing.length > 0 &&
      `现在做不了${missing.map(({ makes }) => MUSIC_MAKES_LABELS[makes]).join('和')}，原因见 models，要主人在“模型”页填机器的地址。`,
    off.length > 0 &&
      `有 ${off.length} 首在等主人的机器，它没有开，或者隧道断了。告诉他：出歌的照 deploy/yue2、出配乐的照 deploy/music 运行 up.sh 和 tunnel.sh，开好自动接着做，不用再提。`,
    active.length > off.length &&
      `还有 ${active.length - off.length} 首没有做完，告诉主人在等，不要一直反复问。`,
    isReady &&
      '做好的请主人在网页上听，用 show_owner 带他去“音乐”页。unsure 是程序听写出来的，常常听错，照实告诉他是“可能”。他说用几号，再用 make_music 的 choose。',
    pieces.length === 0 && '还没有出过。先和主人定好词，或者要什么感觉，再用 make_music。',
  ]
    .filter(Boolean)
    .join('');
}

/** 一首歌每句几时唱，太长的分几次读。 */
function describeSong(studio: MusicStudio, musicId: string, from: number) {
  const music = requireMusic(studio, musicId);
  const { timing } = music;
  if (!timing) {
    return {
      text: '这一段还没有每句的时间。是歌的话，用 make_music 的 times 去对；上传的还要问主人要歌词。',
      data: describeMusic(music),
    };
  }
  const doubts = findDoubts(timing);
  const lines = timing.lines.map(({ section, text, startMs, endMs }, index) => ({
    ...{ section, text, start: startMs / 1000, end: endMs / 1000 },
    ...(doubts[index]?.note ? { unsure: cut(doubts[index].note, 80) } : {}),
  }));
  const page = pageOf(lines, from, 5000);
  return {
    text: `${describeDoubts(timing)}。${page.next ? `没有读完，接着用 from: ${page.next}。` : ''}时间是歌里的第几秒，downbeats 是每小节第一拍。`,
    data: {
      ...describeMusic(music),
      ...{ bpm: timing.bpm, lines: page.items, next: page.next },
      ...(from === 1 ? { downbeats: timing.downbeats.map((at) => at / 1000) } : {}),
    },
  };
}
