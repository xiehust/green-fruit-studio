import type { MinimaxSite, VoiceGroup } from '@green-fruit/shared';

/** MiniMax 的一个系统音色。编号里的大小写和空格都要原样发过去。 */
export interface MinimaxVoice {
  id: string;
  name: string;
  group: VoiceGroup;
  sites: readonly MinimaxSite[];
}

const both: readonly MinimaxSite[] = ['cn', 'intl'];
const cn: readonly MinimaxSite[] = ['cn'];
const intl: readonly MinimaxSite[] = ['intl'];

/**
 * 两个站点官方列出的普通话和粤语系统音色，2026-12-30 核对，见 docs/research/minimax-api.md。同一个编号在两边是同一
 * 个音色。名字照国内站的写法；只有国际站有的，名字是我们译的。按哪一类排，是我们照名字分的。
 */
export const MINIMAX_VOICES: readonly MinimaxVoice[] = [
  { id: 'Chinese (Mandarin)_News_Anchor', name: '新闻女声', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_Mature_Woman', name: '傲娇御姐', group: 'woman', sites: both },
  { id: 'Arrogant_Miss', name: '嚣张小姐', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_HK_Flight_Attendant', name: '港普空姐', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_Warm_Bestie', name: '温暖闺蜜', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_Sweet_Lady', name: '甜美女声', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_Wise_Women', name: '阅历姐姐', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_Warm_Girl', name: '温暖少女', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_Gentle_Senior', name: '温柔学姐', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_Crisp_Girl', name: '清脆少女', group: 'woman', sites: both },
  { id: 'Chinese (Mandarin)_Soft_Girl', name: '柔和少女', group: 'woman', sites: both },
  { id: 'female-shaonv', name: '少女', group: 'woman', sites: cn },
  { id: 'female-yujie', name: '御姐', group: 'woman', sites: cn },
  { id: 'female-chengshu', name: '成熟女性', group: 'woman', sites: cn },
  { id: 'female-tianmei', name: '甜美女性', group: 'woman', sites: cn },
  { id: 'female-shaonv-jingpin', name: '少女（测试版）', group: 'woman', sites: cn },
  { id: 'female-yujie-jingpin', name: '御姐（测试版）', group: 'woman', sites: cn },
  { id: 'female-chengshu-jingpin', name: '成熟女性（测试版）', group: 'woman', sites: cn },
  { id: 'female-tianmei-jingpin', name: '甜美女性（测试版）', group: 'woman', sites: cn },
  { id: 'tianxin_xiaoling', name: '甜心小玲', group: 'woman', sites: cn },
  { id: 'qiaopi_mengmei', name: '俏皮萌妹', group: 'woman', sites: cn },
  { id: 'wumei_yujie', name: '妩媚御姐', group: 'woman', sites: cn },
  { id: 'diadia_xuemei', name: '嗲嗲学妹', group: 'woman', sites: cn },
  { id: 'danya_xuejie', name: '淡雅学姐', group: 'woman', sites: cn },
  { id: 'Chinese (Mandarin)_BashfulGirl', name: '害羞少女', group: 'woman', sites: intl },
  { id: 'Chinese (Mandarin)_ExplorativeGirl', name: '好奇少女', group: 'woman', sites: intl },
  { id: 'Chinese (Mandarin)_IntellectualGirl', name: '知性少女', group: 'woman', sites: intl },
  { id: 'Chinese (Mandarin)_Laid_BackGirl', name: '慵懒少女', group: 'woman', sites: intl },
  { id: 'Chinese (Mandarin)_Warm_HeartedGirl', name: '热心少女', group: 'woman', sites: intl },
  { id: 'Chinese (Mandarin)_Reliable_Executive', name: '沉稳高管', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Unrestrained_Young_Man', name: '不羁青年', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Gentleman', name: '温润男声', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Male_Announcer', name: '播报男声', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Southern_Young_Man', name: '南方小哥', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Gentle_Youth', name: '温润青年', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Radio_Host', name: '电台男主播', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Lyrical_Voice', name: '抒情男声', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Straightforward_Boy', name: '率真弟弟', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Sincere_Adult', name: '真诚青年', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Stubborn_Friend', name: '嘴硬竹马', group: 'man', sites: both },
  { id: 'Chinese (Mandarin)_Pure-hearted_Boy', name: '清澈邻家弟弟', group: 'man', sites: both },
  { id: 'male-qn-qingse', name: '青涩青年', group: 'man', sites: cn },
  { id: 'male-qn-jingying', name: '精英青年', group: 'man', sites: cn },
  { id: 'male-qn-badao', name: '霸道青年', group: 'man', sites: cn },
  { id: 'male-qn-daxuesheng', name: '青年大学生', group: 'man', sites: cn },
  { id: 'male-qn-qingse-jingpin', name: '青涩青年（测试版）', group: 'man', sites: cn },
  { id: 'male-qn-jingying-jingpin', name: '精英青年（测试版）', group: 'man', sites: cn },
  { id: 'male-qn-badao-jingpin', name: '霸道青年（测试版）', group: 'man', sites: cn },
  { id: 'male-qn-daxuesheng-jingpin', name: '青年大学生（测试版）', group: 'man', sites: cn },
  { id: 'bingjiao_didi', name: '病娇弟弟', group: 'man', sites: cn },
  { id: 'junlang_nanyou', name: '俊朗男友', group: 'man', sites: cn },
  { id: 'chunzhen_xuedi', name: '纯真学弟', group: 'man', sites: cn },
  { id: 'lengdan_xiongzhang', name: '冷淡学长', group: 'man', sites: cn },
  { id: 'badao_shaoye', name: '霸道少爷', group: 'man', sites: cn },
  { id: 'Chinese (Mandarin)_Kind-hearted_Antie', name: '热心大婶', group: 'elder', sites: both },
  { id: 'Chinese (Mandarin)_Humorous_Elder', name: '搞笑大爷', group: 'elder', sites: both },
  { id: 'Chinese (Mandarin)_Kind-hearted_Elder', name: '花甲奶奶', group: 'elder', sites: both },
  { id: 'Chinese (Mandarin)_Warm-HeartedAunt', name: '热心阿姨', group: 'elder', sites: intl },
  { id: 'clever_boy', name: '聪明男童', group: 'child', sites: cn },
  { id: 'cute_boy', name: '可爱男童', group: 'child', sites: cn },
  { id: 'lovely_girl', name: '萌萌女童', group: 'child', sites: cn },
  { id: 'Robot_Armor', name: '机械战甲', group: 'special', sites: both },
  { id: 'Chinese (Mandarin)_Cute_Spirit', name: '憨憨萌兽', group: 'special', sites: both },
  { id: 'cartoon_pig', name: '卡通猪小琪', group: 'special', sites: cn },
  { id: 'Cantonese_ProfessionalHost (F)', name: '专业女主持', group: 'cantonese', sites: both },
  { id: 'Cantonese_GentleLady', name: '温柔女声', group: 'cantonese', sites: both },
  { id: 'Cantonese_ProfessionalHost (M)', name: '专业男主持', group: 'cantonese', sites: both },
  { id: 'Cantonese_PlayfulMan', name: '活泼男声', group: 'cantonese', sites: both },
  { id: 'Cantonese_CuteGirl', name: '可爱女孩', group: 'cantonese', sites: both },
  { id: 'Cantonese_KindWoman', name: '善良女声', group: 'cantonese', sites: both },
];
