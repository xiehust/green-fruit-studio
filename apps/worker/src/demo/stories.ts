import type { NewWorkInput, Scenario } from '@green-fruit/shared';

interface DemoShot {
  /** 出场的人，按下面 people 里的称呼。 */
  cast: string[];
  action: string;
  seconds?: number;
  size?: string;
  cameraMove?: string;
  blocking?: string;
  lines?: { speaker: string; text: string; tone?: string }[];
  /** 不配音，停在“没配音”。 */
  silent?: boolean;
  /** 依次生成几个视频，各演示什么情况。 */
  videos?: Scenario[];
  /** 选用第几个候选，从 1 开始。 */
  select?: number;
  /** 选用之后再改第一句台词，让它显示可能过期。 */
  changeLine?: string;
}

export interface DemoStory {
  work: Omit<NewWorkInput, 'requestId'>;
  people: {
    name: string;
    aliases: string[];
    appearance: string;
    voiceId: string;
    look: string;
    description: string;
    /** 定稿图的文件名，后面接 -front、-side 和 -face。图在 assets/demo，由 npm run demo:draw 画出。 */
    picture: string;
  }[];
  /** 第一个是这一集用的，其余只定稿，留给以后的场。 */
  locations: { name: string; description: string; picture: string }[];
  episode: string;
  time: string;
  shots: DemoShot[];
}

/**
 * 两部示例作品，镜头分别停在不同的进度，一打开就能看到各种情况。
 * 第二部的画风是真人，但插画画不出真人，所以那几张参考图上都写着“示意图”。
 */
export const STORIES: DemoStory[] = [
  {
    work: {
      name: '示例：雨夜站台',
      aspectRatio: '9:16',
      styleType: 'anime',
      styleDescription: '二维赛璐璐，清晰线稿，青灰夜色配暖黄站灯',
      budgetLimitCents: 30_000,
    },
    people: [
      {
        name: '阿栀',
        aliases: ['小栀'],
        appearance: '二十四岁，黑色长直发，琥珀色眼睛，左侧戴白色栀子花发卡',
        voiceId: 'simulated:young-woman-calm',
        look: '米色大衣',
        description: '米色羊毛大衣，没有腰带，白色高领毛衣，深色长裤',
        picture: 'zhi',
      },
      {
        name: '陆沉',
        aliases: [],
        appearance: '二十六岁，黑色短发，灰蓝色眼睛，右眉有一道浅疤，身形高瘦',
        voiceId: 'simulated:young-man-cool',
        look: '深灰风衣',
        description: '深灰蓝色双排扣长风衣，领子立起，黑色圆领毛衣',
        picture: 'lu',
      },
    ],
    locations: [
      {
        name: '旧站台',
        description: '老旧的小站台，铁皮顶棚，暖黄站灯，红色自动售货机，木长椅，地面有积水',
        picture: 'station',
      },
      {
        name: '末班车厢',
        description: '夜里的空车厢，两排绿色长座，白色吊环，窗外是城市灯火',
        picture: 'carriage',
      },
      {
        name: '医院天台',
        description: '清晨的天台，晾着白床单，铁栏杆外是城市和初升的太阳',
        picture: 'rooftop',
      },
    ],
    episode: '重逢',
    time: '雨夜，站灯昏黄',
    shots: [
      {
        cast: ['阿栀', '陆沉'],
        seconds: 7,
        size: 'medium_close',
        cameraMove: 'push_in',
        action: '阿栀缓慢抬起头，看着陆沉',
        blocking: '阿栀在左，脸朝右；陆沉在右，脸朝左，两人相距两步',
        lines: [
          { speaker: '阿栀', text: '你说过会等我的。', tone: '克制' },
          { speaker: '陆沉', text: '我等了，整整三年。', tone: '低沉' },
        ],
        videos: ['success', 'success'],
        select: 2,
      },
      {
        cast: ['阿栀'],
        size: 'close',
        cameraMove: 'static',
        action: '阿栀低下头，肩膀微微颤动',
        videos: ['success', 'success'],
      },
      {
        cast: ['陆沉'],
        size: 'medium',
        action: '陆沉向前走了一步，又停下',
        lines: [{ speaker: '陆沉', text: '别走。', tone: '急切' }],
        videos: ['success'],
        select: 1,
        changeLine: '先别走。',
      },
      {
        cast: ['阿栀', '陆沉'],
        size: 'wide',
        action: '列车进站的光从右边照过来，阿栀转头看去',
        blocking: '阿栀在左，陆沉在右，都背对镜头',
        lines: [{ speaker: '阿栀', text: '车来了。' }],
      },
      {
        cast: ['阿栀'],
        action: '阿栀走向车门，停住，没有回头',
        lines: [{ speaker: '阿栀', text: '这一次，换你来找我。' }],
        silent: true,
      },
      { cast: [], action: '' },
    ],
  },
  {
    work: {
      name: '示例：码头清晨',
      aspectRatio: '16:9',
      styleType: 'realistic',
      styleDescription: '阴天冷白自然光，工装有潮湿的褶皱，轻微手持晃动',
      budgetLimitCents: 30_000,
    },
    people: [
      {
        name: '林岚',
        aliases: [],
        appearance: '虚构人物，二十八岁，深棕色利落短发',
        voiceId: 'simulated:young-woman-bright',
        look: '工装',
        description: '灰蓝色快递工装，反光条磨旧了，白色圆领内搭，深色工装裤',
        picture: 'lin',
      },
      {
        name: '老周',
        aliases: ['周师傅'],
        appearance: '虚构人物，六十岁，头发花白',
        voiceId: 'simulated:elder',
        look: '旧雨衣',
        description: '褪色的土黄雨衣，深色雨靴',
        picture: 'zhou',
      },
    ],
    locations: [
      {
        name: '货运码头',
        description: '两侧堆着集装箱，水泥地潮湿有积水，缆桩边盘着缆绳，远处是灰色的江面和吊车',
        picture: 'dock',
      },
    ],
    episode: '错过的船',
    time: '清晨，阴天',
    shots: [
      {
        cast: ['林岚', '老周'],
        seconds: 7,
        size: 'medium',
        cameraMove: 'handheld',
        action: '林岚喘着气停下，老周继续收拾缆绳',
        blocking: '林岚在左，朝右；老周在右，侧身对着她，中间隔着一堆缆绳',
        lines: [
          { speaker: '林岚', text: '最后一班船几点开？', tone: '着急' },
          { speaker: '老周', text: '早就开走了。', tone: '平淡' },
        ],
        videos: ['success', 'success'],
        select: 1,
      },
      {
        cast: ['林岚'],
        seconds: 5,
        size: 'wide',
        cameraMove: 'tracking',
        action: '林岚追上滑走的推车，右手抓住把手',
        videos: ['moderation', 'success'],
        select: 1,
      },
      {
        cast: ['林岚'],
        size: 'close',
        action: '林岚看向江面，慢慢平复呼吸',
        videos: ['submit_timeout'],
      },
    ],
  },
];
