import { IMAGE_PURPOSE_LABELS, seconds } from '@green-fruit/shared';
import { describeShot, PROCESS_HEADING, SHOT_TIME, STYLES } from './magi-2.ts';
import { identitiesOf } from './names.ts';
import type { ScheduledLine } from './schedule.ts';
import { type PromptContent, type PromptSpec, prepareVideo, quote, say } from './segment-video.ts';
import type { VideoCapabilities, VideoModel } from './video.ts';

/**
 * 录音怎么用，全部只由这一处决定：
 * - locked：录音原样留在视频里，模型只照着它画口型。
 * - voices：每个人发一段录音，只参考音色，台词由模型照提示词念。口型对的是它自己念的，不是录音。
 * 已经提交的任务照提交时记下的来，改了这里不影响它们。
 */
const SPEECH: 'locked' | 'voices' = 'locked';

/** 数字的依据见 docs/research/magi-2-self-hosted.md。 */
const CAPABILITIES: VideoCapabilities = {
  minSeconds: 2,
  maxSeconds: 30,
  // 文档写的是最多 16,384 个词元，没有写字符。一个汉字有时不止一个词元，所以按 10,000 个字符，留些余量。
  maxPromptLength: 10_000,
  // 服务器最多收 50 张，但一次最多 12 个文件，要给每个人的声音留位置。和官方接口用得一样多。
  maxImages: 10,
  maxVideos: 0,
  maxVideoSeconds: 0,
  maxAudios: 10,
  minClipSeconds: 2,
  maxAudioSeconds: 60,
  maxFiles: 12,
  audioNeedsPicture: false,
  framesExcludeReferences: true,
  image: {
    minSide: 16,
    // 成片只有 720p，素材又要经过隧道传过去，所以缩小一些，不用传很久。
    maxSide: 1536,
    maxRatio: 100,
    maxPixels: null,
    maxBytes: 4_000_000,
  },
};

export const SELF_HOSTED_MAGI_2: Omit<VideoModel, 'simulated'> = {
  // 任务靠它认出是哪一个，所以不能和官方的重名。
  model: 'self-hosted-magi-2',
  label: '自部署 MAGI-2',
  protocol: 'self_hosted_magi',
  capabilities: CAPABILITIES,
  resolution: '720p',
  frameRate: 25,
  upscale: null,
  canCancel: true,
  submitsPerMinute: null,
  consoleUrl: null,
  free: true,
  picksSeed: true,
  // 成片比请求的长一两帧，录音不够长的地方会由模型自己编出声音。多出来的服务器会裁掉。
  lockedSound: { tailMs: 500, sampleRate: () => 48_000 },
  whyNoOpenings: '它的首帧不能和参考图、标准音一起用',
  withoutVoice: 'spoken',
  prepare: (segment, options) => prepareVideo(selfHostedPrompt(SPEECH), segment, options),
  modes: [
    {
      mode: 'realtime',
      priceNote: 'studio 不另外计费，机器的费用按你自己的开机时间算',
      waitNote: '一次只做一条，几秒的镜头一分钟左右，多的排队',
      whereToFindId: '',
      cents: () => 0,
    },
  ],
};

/**
 * 和官方的写法相近，有两处不同：素材统一编成 ref_1、ref_2，图片在前；每句台词写明用哪种语言说，参考音色时还要写明
 * 照谁的声音，不写就念不出来或者乱念。录音留在视频里时也写上台词：模型要知道哪一句是谁说的。
 */
function writePrompt({
  segment,
  timeline,
  images,
  voices,
  previz,
  hasLines,
}: PromptContent): string {
  const identities = identitiesOf(segment);
  const identify = (characterId: string) => identities.get(characterId) ?? '身份不明的人';
  const refs = (owner: string | null) =>
    images
      .map((image, index) => ({ ...image, ref: `ref_${index + 1}` }))
      .filter((image) => image.characterId === owner)
      .map((image) => `${image.ref}（${IMAGE_PURPOSE_LABELS[image.purpose]}）`)
      .join('、');
  const voiceOf = new Map(
    voices.map(({ characterId }, index) => [characterId, `ref_${images.length + index + 1}`]),
  );

  const people = segment.characters.map(({ characterId, look }) => {
    const identity = identify(characterId);
    if (!look) return `${identity}：只有声音，不出现在画面里。`;
    return `${refs(characterId)}：都是${identity}。照着参考图里的脸、发型、服装和身体比例，不沿用站姿、背景和构图。${say(look.appearance)}${say(look.description)}`;
  });
  const place = `${refs(null)}：场景。照着空间结构、陈设和材质，不要图中的人。${say(segment.location.description)}`;
  const samples = [...voiceOf].map(
    ([characterId, ref]) =>
      `${ref}：${identify(characterId)}的声音样本。只照着音色，不念样本里的内容。`,
  );

  const orientation = segment.aspectRatio === '9:16' ? '竖屏' : '横屏';
  const cuts = timeline.slice(1).map(({ startMs }) => seconds(startMs));
  const overview = [
    `${seconds(timeline.at(-1)?.endMs ?? 0)} 秒，${segment.aspectRatio} ${orientation}。${STYLES[segment.style.type]}。${say(segment.style.description)}`,
    segment.time && `时间和光线：${say(segment.time)}`,
    segment.blocking && `开场站位：${say(segment.blocking)}`,
    timeline.length === 1
      ? '一镜到底，不切镜。'
      : `共 ${timeline.length} 个镜头，切点是第 ${cuts.join('、')} 秒，不要多切。`,
  ];
  // 有画外音时不能写“没有旁白”，模型可能会把画外音也去掉。
  const hasOffscreen = timeline.some(({ lines }) => lines.some((line) => line.offscreen));
  const narration = hasOffscreen ? '除了上面写明的画外音，没有别的旁白' : '没有旁白';

  return [
    '【参考素材】',
    ...people,
    place,
    ...samples,
    '',
    '【整体内容】',
    ...overview.filter((text) => text !== ''),
    '',
    PROCESS_HEADING,
    ...timeline.flatMap((scheduled, index) =>
      describeShot(scheduled, index, { segment, previz }, identify, (line, peopleInFrame) =>
        describeLine(
          line,
          peopleInFrame,
          identify(line.characterId),
          voiceOf.get(line.characterId),
        ),
      ),
    ),
    '',
    '【声音】',
    hasLines
      ? `对白只有上面写明的几句，一字不改，不重复，不增加。动作和环境的声音轻微，不盖过对白。没有音乐，${narration}。`
      : '没有对白，没有人开口说话。只有画面里动作和环境发出的声音。没有音乐，没有旁白。',
    '',
    '【全局要求】',
    '同一个人从头到尾外观不变，转身、遮挡和切镜之后也一样。画面里没有字幕、文字和水印，没有上面没写到的人。',
  ].join('\n');
}

function describeLine(
  line: ScheduledLine,
  peopleInFrame: number,
  who: string,
  voice: string | undefined,
): string {
  const when = `第 ${seconds(line.startMs)} 秒到第 ${seconds(line.endMs)} 秒`;
  const language = /\p{Script=Han}/u.test(line.text) ? ' in Mandarin Chinese' : '';
  const speaks = `${who} speaks${language}${voice ? `, in the voice of ${voice}` : ''}`;
  const tone = line.tone ? `语气：${say(line.tone)}` : '';
  if (line.offscreen) {
    const closed = peopleInFrame > 0 ? '画面里的人都闭着嘴。' : '';
    return `${when}，画外音，说话的人不在画面里：${speaks}: ${quote(line.text)}${tone}${closed}`;
  }
  const others = peopleInFrame > 1 ? '其他人闭着嘴听。' : '';
  return `${when}，${speaks}: ${quote(line.text)}${tone}口型逐字对上，嘴部没有遮挡。${others}`;
}

export const selfHostedPrompt = (speech: 'locked' | 'voices'): PromptSpec => ({
  label: '自部署 MAGI-2',
  capabilities: CAPABILITIES,
  // 都不收费，有空位就带上地点的其他角度。
  freeImages: CAPABILITIES.maxImages,
  marks: { image: 'ref_', audio: 'ref_' },
  sharedNumbers: true,
  speech,
  // 真的那一条推迟了 1.05 秒，所以多留 1.1 秒。
  lateStartMs: 1100,
  processHeading: PROCESS_HEADING,
  shotTime: SHOT_TIME,
  write: writePrompt,
});
