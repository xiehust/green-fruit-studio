import {
  type ContactSheet,
  IMAGE_PURPOSE_LABELS,
  IMAGE_PURPOSES,
  type ImageGeneration,
  PLATE_SIDES,
  PURPOSES_OF_TARGET,
  type Reference,
  type Shot,
  type ShotJobs,
  type Stage,
} from '@green-fruit/shared';
import { z } from 'zod';
import { numbered, requireNumber } from '../../candidate-numbers.ts';
import { ApiError } from '../../errors.ts';
import type { UndoDraft } from '../undo.ts';
import { pickPicture, viewPictures, viewPlates } from './pictures.ts';
import { cut, readTool, TAGGED, type Tool, writeTool } from './tool.ts';

const NUMBER = '网页上的编号，要和 jobId 对得上';

const oneOf = {
  lookId: z.uuid().optional(),
  locationId: z.uuid().optional(),
};
const urlOf = ({
  lookId,
  locationId,
}: {
  lookId?: string | undefined;
  locationId?: string | undefined;
}) => {
  if (!lookId === !locationId) {
    throw new ApiError(400, 'invalid_input', 'lookId 和 locationId 要正好填一个');
  }
  return lookId ? `/api/looks/${lookId}` : `/api/locations/${locationId}`;
};
const kindOf = ({ kind }: Reference) => (kind === 'look' ? 'look' : 'location');
const nameOf = ({ characterName, name }: Reference) =>
  characterName ? `${characterName}·${name}` : name;

const choice = {
  jobId: z.uuid().nullable(),
  number: z.int().positive().nullable().describe(NUMBER),
};

export const candidateTools: Tool[] = [
  readTool({
    name: 'view_candidates',
    title: '看候选的画面',
    description:
      '把定稿和几个候选拼成一张图给你看，每一格上面写着是第几个：填 shotId 看镜头的视频候选，每个取几帧；填 lookId 或 locationId 看出好的图；填 sceneId 看这一场的开场图，numbers 写镜头的编号；再填 plate 就看那一面空景的候选，numbers 写候选的编号。对照定稿看脸、头发、衣服、人数、左右和手，再说哪里不像，推荐一个。和主人说时用格子里写的编号，网页上也是它。你可能看错，要告诉主人自己再看一眼。',
    input: z.strictObject({
      shotId: z.uuid().optional(),
      sceneId: z.uuid().optional(),
      plate: z.enum(PLATE_SIDES).optional(),
      ...oneOf,
      numbers: z
        .array(z.int().positive())
        .min(1)
        .max(4)
        .optional()
        .describe('看哪几个，填编号；不填就看最新的'),
    }),
    run: async ({ call }, { shotId, sceneId, plate, numbers, ...reference }) => {
      if (sceneId && plate) return viewPlates(call, sceneId, plate, numbers);
      if (plate) throw new ApiError(400, 'invalid_input', '看空景要连 sceneId 一起填');
      if (sceneId) return viewPictures(call, sceneId, numbers);
      const base = shotId ? `/api/shots/${shotId}` : urlOf(reference);
      const query = numbers ? `?numbers=${numbers.join(',')}` : '';
      const { rows, notes, ...image } = await call<ContactSheet>(
        'GET',
        `${base}/contact-sheet${query}`,
      );
      return {
        text: `从上到下：${rows.join('；')}。${TAGGED}${notes.map((note) => `${note}。`).join('')}${
          shotId
            ? '推荐一个并说明理由；主人同意之后用 choose_candidate。'
            : '推荐一个；主人同意之后用 use_image 放进图位，再用 approve_reference 定稿。'
        }`,
        image,
      };
    },
  }),

  writeTool({
    name: 'use_image',
    title: '把图放进图位',
    description:
      '把出好的一张图放进造型或地点的图位，换下来的还在。三视图会自动裁成正面、侧面、脸部特写，purposes 可以只写其中几格。放进去还不是定稿。',
    input: z.strictObject({
      ...oneOf,
      jobId: z.uuid().describe('view_candidates 里的候选'),
      number: z.int().positive().describe(NUMBER),
      purposes: z.array(z.enum(IMAGE_PURPOSES)).min(1).max(3).optional(),
    }),
    destructive: true,
    run: async ({ call }, { jobId, number, purposes, ...reference }) => {
      const url = urlOf(reference);
      const state = await call<ImageGeneration>('GET', `${url}/image-generation`);
      const candidate = state.candidates.find((one) => one.jobId === jobId);
      requireNumber(state.candidates, { jobId, number }, '出好的图');
      if (!candidate) throw new ApiError(404, 'not_found', '没有这张图');
      const slots = purposes ?? [...PURPOSES_OF_TARGET[candidate.target]];
      const before = await call<Reference>('GET', url);
      const old = (purpose: string) =>
        purpose === 'other' ? undefined : before.images.find((one) => one.purpose === purpose)?.id;
      const after = await call<Reference>('POST', `${url}/chosen-images`, {
        jobId,
        slots: slots.map((purpose) => {
          const replaces = old(purpose);
          return { purpose, ...(replaces ? { replaces } : {}) };
        }),
      });
      const undo = slots.flatMap((purpose): UndoDraft[] => {
        const placed = after.images.find(
          (one) =>
            one.purpose === purpose && before.images.every((earlier) => earlier.id !== one.id),
        );
        // 本来就放着它。
        if (!placed) return [];
        return [
          {
            kind: 'place',
            what: kindOf(after),
            id: after.id,
            purpose,
            mediaId: placed.id,
            before: old(purpose) ?? null,
          },
        ];
      });
      return {
        text:
          after.status === 'approved'
            ? '放好了。'
            : '放好了。请主人看过，他说可以之后用 approve_reference 定稿。',
        data: { status: after.status },
        activity: {
          workId: after.work.id,
          summary: `给“${nameOf(after)}”用候选 ${number} 换上了${slots.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]).join('、')}图`,
          target: { page: kindOf(after), id: after.id },
          undo,
        },
      };
    },
  }),

  writeTool({
    name: 'approve_reference',
    title: '定稿',
    description:
      '主人看过图和描述、说可以之后才能调用。定稿之后镜头才能生成视频，生成时用的是定稿那一刻的文字和图。一次可以定很多个，一起成功或者一起不定。',
    input: z.strictObject({
      items: z.array(z.strictObject(oneOf)).min(1).max(50),
    }),
    needsQuote: true,
    run: async ({ call }, { items }) => {
      const undo: UndoDraft[] = [];
      const names: string[] = [];
      let workId: string | null = null;
      for (const item of items) {
        const url = urlOf(item);
        const seen = await call<Reference>('GET', url);
        workId = seen.work.id;
        if (seen.status === 'approved') continue;
        const after = await call<Reference>('POST', `${url}/approvals`, {
          version: seen.version,
          ...(seen.character ? { characterVersion: seen.character.version } : {}),
          imageIds: seen.images.map(({ id }) => id),
        }).catch((error) => {
          if (!(error instanceof ApiError)) throw error;
          throw new ApiError(error.status, error.code, `“${nameOf(seen)}”${error.message}`);
        });
        names.push(nameOf(after));
        undo.push({
          kind: 'withdraw',
          what: kindOf(after),
          id: after.id,
          approvedId: after.approved[0]?.id ?? '',
        });
      }
      if (names.length === 0) throw new ApiError(409, 'not_ready', '这几个本来就是定稿');
      return {
        text: `定稿了 ${names.length} 个。用 read_episode 看哪些镜头可以生成了。`,
        activity: {
          workId,
          summary: `定稿了${names
            .slice(0, 6)
            .map((name) => `“${name}”`)
            .join('、')}${names.length > 6 ? `等 ${names.length} 个` : ''}`,
          ...(workId ? { target: { page: 'settings', workId } } : {}),
          undo,
        },
      };
    },
  }),

  writeTool({
    name: 'choose_candidate',
    title: '选用候选',
    description:
      '主人看过候选、说用哪个之后才能调用。一次可以选很多个，一起成功或者一起不选。videos 选视频，lines 选配音，pictures 选开场图和空景，填 sceneId 和镜头编号 shot，或者 plate；jobId 和 number 都填 null 是取消选用。候选因为内容改过而可能过期，主人说不影响、继续用的，写进 keep。',
    input: z.strictObject({
      videos: z
        .array(z.strictObject({ shotId: z.uuid(), ...choice }))
        .max(100)
        .default([]),
      lines: z
        .array(z.strictObject({ shotId: z.uuid(), lineId: z.uuid(), ...choice }))
        .max(100)
        .default([]),
      pictures: z
        .array(
          z.strictObject({
            sceneId: z.uuid(),
            shot: z.int().positive().optional(),
            plate: z.enum(PLATE_SIDES).optional(),
            ...choice,
          }),
        )
        .max(100)
        .default([]),
      keep: z
        .array(z.strictObject({ shotId: z.uuid(), jobId: z.uuid() }))
        .max(100)
        .default([]),
    }),
    needsQuote: true,
    destructive: true,
    run: async ({ call }, { videos, lines, pictures, keep }) => {
      const undo: UndoDraft[] = [];
      const said: string[] = [];
      let last: Shot | null = null;
      const read = async (shotId: string) => {
        last = await call<Shot>('GET', `/api/shots/${shotId}`);
        const jobs = await call<ShotJobs>('GET', `/api/shots/${shotId}/jobs`);
        return { shot: last, jobs };
      };
      for (const { shotId, jobId, number } of videos) {
        const { shot, jobs } = await read(shotId);
        const where = `镜头 ${shot.number} `;
        requireNumber(jobs.candidates, { jobId, number }, where);
        const before = jobs.selection?.jobId ?? null;
        if (before === jobId) continue;
        const { id } = shot.segment;
        await call('POST', `/api/segments/${id}/selection`, { jobId, replaces: before });
        undo.push({ kind: 'select', what: 'segments', id, jobId, before });
        said.push(
          jobId ? `选用了镜头 ${shot.number} 的候选 ${number}` : `取消了镜头 ${shot.number} 的选用`,
        );
      }
      for (const { shotId, lineId, jobId, number } of lines) {
        const { shot, jobs } = await read(shotId);
        const line = jobs.lines.find((one) => one.lineId === lineId);
        if (!line) throw new ApiError(404, 'not_found', `镜头 ${shot.number} 没有这句台词`);
        requireNumber(line.takes, { jobId, number }, `镜头 ${shot.number} 这句台词的配音`);
        const before = line.selection?.jobId ?? null;
        if (before === jobId) continue;
        await call('POST', `/api/lines/${lineId}/selection`, { jobId, replaces: before });
        undo.push({ kind: 'select', what: 'lines', id: lineId, jobId, before });
        const text = shot.lines.find(({ id }) => id === lineId)?.text ?? '';
        said.push(
          `${jobId ? '选用了' : '取消选用'}“${cut(text, 15)}”的配音${jobId ? `候选 ${number}` : ''}`,
        );
      }
      let stage: Stage | null = null;
      for (const wish of pictures) {
        const picked = await pickPicture(call, wish);
        if (!picked) continue;
        stage = picked.stage;
        undo.push(picked.undo);
        said.push(picked.said);
      }
      for (const { shotId, jobId } of keep) {
        const { shot, jobs } = await read(shotId);
        const found =
          jobs.candidates.find((one) => one.jobId === jobId) ??
          jobs.lines.flatMap(({ takes }) => takes).find((one) => one.jobId === jobId);
        if (!found) throw new ApiError(404, 'not_found', `镜头 ${shot.number} 没有这个候选`);
        if (!found.expired) continue;
        await call('POST', `/api/jobs/${jobId}/accept-changes`, {
          fingerprint: found.changesFingerprint,
        });
        const video = numbered(jobs.candidates).find(([, one]) => one === found);
        said.push(`镜头 ${shot.number} 的${video ? `候选 ${video[0]}` : '配音'}继续用`);
      }
      if (said.length === 0) throw new ApiError(409, 'not_ready', '本来就是这样，没有要改的');
      const shot = last as Shot | null;
      const own = stage as Stage | null;
      return {
        text: `记下了。${keep.length > 0 ? '“继续用”不能改回去。' : ''}${
          shot || !own
            ? '用 read_episode 看还有哪些镜头等着选。'
            : pictures.some(({ jobId, shot: number }) => jobId && number !== undefined)
              ? '主人自己在网页上拍这几个镜头时，会从那张图开始。你提交时照旧不用它，他点名要这样拍，才填 fromOpenings: true。'
              : ''
        }`,
        activity: {
          workId: shot?.work.id ?? own?.workId ?? null,
          episodeId: shot?.episode.id ?? own?.episodeId ?? null,
          summary:
            said.length > 4
              ? `${said.slice(0, 4).join('；')}等 ${said.length} 处`
              : said.join('；'),
          ...(shot
            ? said.length === 1
              ? { target: { page: 'shot', shotId: shot.id } }
              : { target: { page: 'episode', episodeId: shot.episode.id } }
            : own
              ? { target: { page: 'stage', id: own.sceneId } }
              : {}),
          ...(undo.length > 0 ? { undo } : {}),
        },
      };
    },
  }),
];
