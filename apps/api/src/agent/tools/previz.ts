import {
  type ContactSheet,
  PREVIZ_FRAMES_MAX,
  PREVIZ_SIDES,
  type Previz,
  type SavedPreviz,
  type SegmentPreviz,
  type Shot,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import { SHOWN_STAGE, saveStage, stageInputSchema, viewStage } from './stage.ts';
import { fromSchema, readTool, type Tool, writeTool } from './tool.ts';

const HOW = '写法见 references/previz.md';

export const previzTools: Tool[] = [
  readTool({
    name: 'view_previz',
    title: '看白模和舞台',
    description:
      '填 shotId 看那一段的白模（定动作和运镜的 3D 小人动画）：几帧拼图、代码、有哪几版。填 sceneId 看那一场的舞台（人站哪里，每个镜头的机位和开场姿势）。',
    input: z.strictObject({
      shotId: z.uuid().optional(),
      sceneId: z.uuid().optional(),
      from: fromSchema,
      times: z
        .array(z.number().min(0))
        .min(1)
        .max(PREVIZ_FRAMES_MAX)
        .optional()
        .describe('看哪几秒，不填就平均取'),
      side: z.enum(PREVIZ_SIDES).optional().describe('不从镜头里看，在外面从这一边看，检查站位'),
    }),
    run: async ({ call }, { shotId, sceneId, from, times, side }) => {
      if (sceneId && !shotId) return viewStage(call, sceneId, from);
      if (!shotId || sceneId) {
        throw new ApiError(400, 'invalid_input', 'shotId 和 sceneId 要正好填一样');
      }
      const { shot, previz } = await readOf(call, shotId);
      if (!previz.current) {
        return {
          text: `这一段还没有白模。要写的话用 save_previz，${HOW}。`,
          data: { shots: spansOf(previz), seconds: lengthOf(previz) },
        };
      }
      const { text, image } = await look(call, previz.current, times, side);
      return {
        text: `${text}${mismatchOf(previz)}改它用 save_previz；满意了用 show_owner 带主人去看。`,
        data: {
          shotNumber: shot.number,
          version: previz.current.number,
          versions: previz.versions.map(({ number }) => number),
          shots: spansOf(previz),
          people: previz.current.people.map(({ name, color, characterId }) => ({
            name,
            color,
            ...(characterId ? {} : { unknown: true }),
          })),
          code: previz.current.code,
        },
        image,
      };
    },
  }),

  writeTool({
    name: 'save_previz',
    title: '写白模，摆舞台',
    description: `填 shotId 是给那一段写白模，马上用上；返回几帧拼图，不对就接着改。先读 references/previz.md。code 是整份；只改几个数时用 edits，在这一版里找到 from 换成 to。version 是换回第几版，0 是不用白模。三样填一样。只填 stage 是摆一场的舞台，先读 references/stage.md，只写要改的。`,
    input: z.strictObject({
      shotId: z.uuid().optional(),
      code: z.string().optional(),
      edits: z
        .array(z.strictObject({ from: z.string().min(1), to: z.string() }))
        .min(1)
        .max(30)
        .optional(),
      version: z.int().min(0).optional(),
      stage: stageInputSchema.optional(),
    }),
    shown: { stage: SHOWN_STAGE },
    run: async ({ call, activityId }, { shotId, code, edits, version, stage }) => {
      const parts = [code, edits, version, stage].filter((one) => one !== undefined);
      if (stage && parts.length === 1 && !shotId) return saveStage({ call, activityId }, stage);
      if (!shotId || stage) {
        throw new ApiError(400, 'invalid_input', '写白模填 shotId，摆舞台只填 stage');
      }
      if (parts.length !== 1) {
        throw new ApiError(400, 'invalid_input', 'code、edits 和 version 要正好填一样');
      }
      const { shot, previz } = await readOf(call, shotId);
      const before = previz.current;
      const url = `/api/segments/${previz.segmentId}/previz`;
      const replaces = before?.id ?? null;
      let after: SavedPreviz;
      let what: string;
      if (version !== undefined) {
        const wanted = previz.versions.find(({ number }) => number === version);
        if (version > 0 && !wanted) {
          const kept = previz.versions.map(({ number }) => number).join('、') || '一版都没有';
          throw new ApiError(404, 'not_found', `没有第 ${version} 版，现在有：${kept}`);
        }
        const previzId = wanted?.id ?? null;
        const chosen = await call<SegmentPreviz>('POST', `${url}/choice`, { previzId, replaces });
        after = { ...chosen, notes: [] };
        what = version > 0 ? `的白模换回第 ${version} 版` : '不用白模了';
      } else {
        const next = code ?? applyEdits(before, edits ?? []);
        after = await call<SavedPreviz>('POST', url, {
          requestId: activityId,
          code: next,
          replaces,
        });
        what = before ? '的白模改了一版' : '写了白模';
      }
      const now = after.current;
      const shown = now && (await look(call, now));
      const strangers = now?.people.filter(({ characterId }) => !characterId) ?? [];
      return {
        text: [
          now ? `第 ${now.number} 版。${shown?.text}` : '去掉了，生成时不带白模。',
          after.notes.length > 0 && `要留意的见 notes。`,
          strangers.length > 0 &&
            '有小人的名字不是作品里的角色，见 unknown；是角色的要写他的称呼。',
          now && '自己先对照动作和站位看一遍，不对就接着改；满意了用 show_owner 带主人去看。',
        ]
          .filter(Boolean)
          .join(''),
        data: {
          version: now?.number ?? null,
          ...(after.notes.length > 0 ? { notes: after.notes.slice(0, 12) } : {}),
          ...(strangers.length > 0 ? { unknown: strangers.map(({ name }) => name) } : {}),
        },
        ...(shown ? { image: shown.image } : {}),
        activity:
          now?.id === before?.id
            ? null
            : {
                workId: shot.work.id,
                episodeId: shot.episode.id,
                summary: `镜头 ${previz.shots.map(({ number }) => number).join('、')} ${what}`,
                target: { page: 'previz', shotId },
                undo: [
                  {
                    kind: 'previz',
                    segmentId: previz.segmentId,
                    previzId: now?.id ?? null,
                    before: replaces,
                  },
                ],
              },
      };
    },
  }),
];

async function readOf(call: Call, shotId: string) {
  const shot = await call<Shot>('GET', `/api/shots/${shotId}`);
  const previz = await call<SegmentPreviz>('GET', `/api/segments/${shot.segment.id}/previz`);
  return { shot, previz };
}

async function look(
  call: Call,
  { id }: Previz,
  times?: readonly number[],
  side?: (typeof PREVIZ_SIDES)[number],
) {
  const query = new URLSearchParams();
  if (times) query.set('times', times.join(','));
  if (side) query.set('side', side);
  const { rows, notes, ...image } = await call<ContactSheet>(
    'GET',
    `/api/previzes/${id}/contact-sheet?${query}`,
  );
  const lines = rows.map((row, index) => `第 ${index + 1} 行 ${row} 秒`).join('；');
  const where = side ? '蓝色的盒子是镜头，小点是它走过的路。' : '';
  return { text: `图里从左到右、从上到下：${lines}。${where}`, image };
}

/** 一处一处地换，每一处都要正好找到一个，不然会改错地方。 */
function applyEdits(previz: Previz | null, edits: readonly { from: string; to: string }[]): string {
  if (!previz) throw new ApiError(409, 'not_ready', '这一段还没有白模，要用 code 写整份');
  let code = previz.code;
  for (const { from, to } of edits) {
    const count = code.split(from).length - 1;
    if (count !== 1) {
      const why = count === 0 ? '里没有' : `里有 ${count} 处`;
      const message = `第 ${previz.number} 版${why}“${from.slice(0, 80)}”，没有改。${count === 0 ? '先用 view_previz 看现在的代码' : '把前后多写一点，让它只有一处'}`;
      throw new ApiError(400, 'invalid_input', message);
    }
    // 用函数，免得 to 里的 $ 有别的意思。
    code = code.replace(from, () => to);
  }
  return code;
}

const spansOf = ({ shots }: SegmentPreviz) =>
  shots.map(({ number, startMs, endMs }) => ({
    number,
    start: startMs / 1000,
    end: endMs / 1000,
  }));
const lengthOf = ({ shots }: SegmentPreviz) => (shots.at(-1)?.endMs ?? 0) / 1000;
const mismatchOf = ({ mismatch }: SegmentPreviz) =>
  mismatch ? `${mismatch}，要照现在的时间改好才能用来生成。` : '';
