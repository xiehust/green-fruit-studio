import type { ImportedVideo, Shot, ShotJobs } from '@green-fruit/shared';
import { VIDEO_NAME_MAX_LENGTH } from '@green-fruit/shared';
import { z } from 'zod';
import { numbered } from '../../candidate-numbers.ts';
import { ApiError } from '../../errors.ts';
import { idOf } from '../content-id.ts';
import { cut, type Tool, writeTool } from './tool.ts';

/** 一次最多给这么多个镜头导入。插件一个一个地读、一个一个地交。 */
const SHOTS_MAX = 40;

export const videoTools: Tool[] = [
  writeTool({
    name: 'import_videos',
    title: '导入视频',
    description:
      '把主人电脑上做好的视频导进镜头，成为候选。不花钱，不会过期。主人说过用哪几个文件才能调用。一次最好不超过 10 个，断了再来不会重复。选用另外问主人，用 choose_candidate；从第几秒开始、放多久用 edit_final。',
    input: z.strictObject({
      videos: z
        .array(
          z.strictObject({
            shotId: z.uuid(),
            file: z.string().min(1).describe('完整路径，mp4、mov、webm、mkv'),
          }),
        )
        .min(1)
        .max(SHOTS_MAX),
    }),
    needsQuote: true,
    run: async ({ call, file }, { videos }) => {
      const [given, ...others] = videos;
      if (!file || !given || others.length > 0) {
        const message =
          '没有收到视频文件，多半是这个对话里的插件比 studio 旧。请主人新开一个对话再试';
        throw new ApiError(409, 'not_ready', message);
      }
      const { shotId } = given;
      const shot = await call<Shot>('GET', `/api/shots/${shotId}`);
      const requestId = idOf(`${shot.segment.id}:${file.sha256}`);
      const jobsOf = () => call<ShotJobs>('GET', `/api/shots/${shotId}/jobs`);
      const numberOf = ({ candidates }: ShotJobs, jobId: string) =>
        numbered(candidates).find(([, one]) => one.jobId === jobId)?.[0] ?? 0;
      const known = new Set((await jobsOf()).candidates.map(({ jobId }) => jobId));
      const name = cut(file.name, VIDEO_NAME_MAX_LENGTH - 2) || '视频';
      const query = new URLSearchParams({ requestId, name });
      const made = await call<ImportedVideo>(
        'POST',
        `/api/shots/${shotId}/videos?${query}`,
        file.content,
      );
      const number = numberOf(await jobsOf(), made.jobId);
      const isNew = !known.has(made.jobId);
      const where = `镜头 ${shot.number} `;
      const video = {
        ...{ shotId, shotNumber: shot.number, jobId: made.jobId, number },
        ...{ seconds: made.durationMs / 1000, width: made.width, height: made.height },
        ...{ frameRate: made.frameRate, shotSeconds: shot.durationMs / 1000 },
      };
      return {
        text: isNew
          ? `${where}导入好了，是候选 ${number}${made.isOriginal ? '' : '，画面转成了 H.264'}。`
          : `${where}以前就导入过这个文件，是候选 ${number}，没有再导一份。`,
        data: video,
        activity: isNew
          ? {
              workId: shot.work.id,
              episodeId: shot.episode.id,
              summary: `给镜头 ${shot.number} 导入了你电脑上的视频“${cut(file.name, 40)}”，是候选 ${number}`,
              target: { page: 'shot', shotId },
            }
          : null,
      };
    },
  }),
];
