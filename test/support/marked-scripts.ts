import type { BreakdownAnswer } from '@green-fruit/models';
import { possibleSpeech, readSource, type SceneSetting } from '@green-fruit/shared';

/**
 * 评审写的 28 份剧本，都是漫剧里常见、又容易认错的写法。每一行都标明了实际是什么、谁说的，
 * 用来造一个完全答对的模型回答，和检查存下来的对不对。
 */
type Said = [speaker: string, quote: string | null, offscreen?: boolean];
export interface MarkedLine {
  t: string;
  /** 场次标题：地点、时间、内外景。 */
  h?: [location: string, time: string, setting: SceneSetting | null];
  /** 台词。quote 为 null 时是冒号后面的全部，括号里的动作除外。 */
  say?: Said[];
  /** 叙述，和画面里的人。 */
  cast?: string[];
  /** 不用拍的说明。 */
  skip?: boolean;
  /** 台词的镜头里，动作写什么。 */
  act?: string;
  /** 集名、人物表，和单独一行的时间。 */
  fmt?: boolean;
}
export interface MarkedScript {
  characters: [name: string, aliases: string[]][];
  lines: MarkedLine[];
}

const H = (
  t: string,
  location: string,
  time = '',
  setting: SceneSetting | null = null,
): MarkedLine => ({ t, h: [location, time, setting] });
const N = (t: string, ...cast: string[]): MarkedLine => ({ t, cast });
const D = (
  t: string,
  speaker: string,
  offscreen = false,
  quote: string | null = null,
): MarkedLine => ({ t, say: [[speaker, quote, offscreen]] });
const M = (t: string, ...say: Said[]): MarkedLine => ({ t, say });
const X = (t: string): MarkedLine => ({ t, skip: true });
const F = (t: string): MarkedLine => ({ t, fmt: true });

export const MARKED_SCRIPTS: Record<string, MarkedScript> = {
  '1漫剧△OS': {
    characters: [
      ['林小雨', ['小雨']],
      ['陆沉', ['陆总']],
      ['苏曼', []],
      ['保镖甲', []],
    ],
    lines: [
      F('第一集：重生归来'),
      H('1-1 日 内 陆家客厅', '陆家客厅', '日', 'interior'),
      F('人物：林小雨、陆沉、苏曼、保镖甲'),
      N('△【特写】林小雨猛地睁开眼，额头全是冷汗。', '林小雨'),
      D('林小雨（OS）：我不是死了吗？', '林小雨', true),
      N('△ 林小雨看向墙上的日历：2019年6月1日。', '林小雨'),
      D('林小雨OS：我重生了……重生在被陆沉退婚的这一天！', '林小雨', true),
      N('△门被推开，陆沉搂着苏曼走进来，身后跟着保镖甲。', '陆沉', '苏曼', '保镖甲'),
      D('陆沉：（冷漠）签了它，陆家不会亏待你。', '陆沉'),
      N('△陆沉把离婚协议甩在茶几上。', '陆沉'),
      D('苏曼：（假惺惺）小雨姐，你别怪阿沉，要怪就怪我吧。', '苏曼'),
      D('林小雨：（冷笑）陆总，五年前你跪着求我嫁给你的时候，可不是这副嘴脸。', '林小雨'),
      D('保镖甲：放肆！', '保镖甲'),
      X('【闪回】'),
      N('△五年前，大雨里，陆沉跪在林家门口。', '陆沉'),
      X('【闪回结束】'),
      D('林小雨：字，我签。但从今天起，你陆沉高攀不起我。', '林小雨'),
      X('【定格】'),
      X('字幕：未完待续'),
    ],
  },
  '2EP大写英文夹杂': {
    characters: [
      ['Mary', []],
      ['顾言', ['顾总', 'Leo']],
      ['小助理', []],
    ],
    lines: [
      F('EP01 The Contract'),
      H('INT. OFFICE - DAY', 'OFFICE', 'DAY', 'interior'),
      N('Mary推开玻璃门，手里抱着一沓文件。', 'Mary'),
      D('Mary：Excuse me, are you the new CEO?', 'Mary'),
      N('顾言转过椅子，摘下墨镜。', '顾言'),
      D('顾言：Yes. 叫我 Leo 就好。', '顾言'),
      D('Mary：OK，Leo，这份 contract 今天 deadline，你必须 sign。', 'Mary'),
      D('顾言：What if I say no?', '顾言'),
      N('小助理探头进来，手机屏幕亮着：3 missed calls。', '小助理'),
      D('小助理：顾总，董事会的人到了！', '小助理'),
      D(
        'Mary：I will wait for you downstairs, please do not make me regret this decision.',
        'Mary',
      ),
    ],
  },
  '3系统流旁白弹幕': {
    characters: [
      ['叶凡', []],
      ['系统', []],
      ['王少', []],
      ['旁白', []],
      ['众人', []],
    ],
    lines: [
      F('第1集'),
      H('场景一：江城大酒店 夜 内', '江城大酒店', '夜', 'interior'),
      D('旁白：叶凡，江城最没用的上门女婿。', '旁白', true),
      N('叶凡端着托盘站在角落，衣服上全是酒渍。', '叶凡'),
      D('王少：哟，这不是叶家的废物吗？', '王少'),
      D('众人：哈哈哈哈！', '众人'),
      D('系统：叮！检测到宿主受辱，神豪系统正式激活！', '系统', true),
      D('叶凡（内心）：系统？我……我有系统了？', '叶凡', true),
      D('系统提示音：恭喜宿主获得一百亿！', '系统', true),
      N('手机震动，屏幕弹出短信。'),
      X('短信：您尾号8888的账户入账10000000000元。'),
      D('叶凡：（慢慢抬起头）王少，这家酒店，我买了。', '叶凡'),
      D('王少：你？买酒店？你连一碗牛肉面都买不起！', '王少'),
      N('全场安静。经理小跑过来，冲叶凡深深鞠躬。', '叶凡'),
    ],
  },
  '4景别冒号': {
    characters: [
      ['沈清', []],
      ['老周', ['周叔']],
    ],
    lines: [
      H('第一场 老巷子 傍晚 外', '老巷子', '傍晚', 'exterior'),
      N('全景：夕阳照着窄巷，晾衣绳上挂满床单。'),
      N('中景：沈清拖着行李箱走来，停在一扇旧木门前。', '沈清'),
      N('特写：沈清的手指抚过门上的刻痕。', '沈清'),
      D('沈清（VO）：十年了，这道刻痕还在。', '沈清', true),
      N('近景：门开了，老周探出头。', '老周'),
      D('老周：谁啊？', '老周'),
      D('沈清：周叔，是我，清清。', '沈清'),
      N('特写：老周手里的搪瓷杯掉在地上。', '老周'),
      X('转场：黑屏'),
    ],
  },
  '5小说式动词带冒号': {
    characters: [
      ['林晚', ['晚晚']],
      ['顾北辰', ['北辰']],
      ['顾母', []],
    ],
    lines: [
      H('第一场 顾家餐厅 夜 内', '顾家餐厅', '夜', 'interior'),
      N('一家人围着长桌吃饭，没有人说话。', '林晚', '顾北辰', '顾母'),
      D('顾母冷笑：嫁进来三年，连个蛋都没下。', '顾母'),
      D('林晚咬着牙：妈，我一直在吃药。', '林晚'),
      D('顾北辰不耐烦：吃饭就吃饭，吵什么。', '顾北辰'),
      { ...D('林晚看着顾北辰：你知道那药是谁给我的吗？', '林晚'), act: '林晚看着顾北辰，眼眶发红' },
      { ...D('顾母拍桌：你什么意思！', '顾母'), act: '顾母拍桌站起' },
      D('林晚笑道：是您，亲手端给我的避孕药。', '林晚'),
      D('顾北辰站起来：晚晚，你说什么？', '顾北辰'),
      D('林晚对顾母说：药渣我留着，已经送去化验了。', '林晚'),
    ],
  },
  '6一行两人': {
    characters: [
      ['阿梅', []],
      ['老周', []],
      ['小宝', []],
    ],
    lines: [
      H('场景：菜市场 早晨 外', '菜市场', '早晨', 'exterior'),
      N('阿梅提着菜篮子在人群里钻，后面跟着小宝。', '阿梅', '小宝'),
      M(
        '阿梅：鱼怎么卖？老周：十二一斤，不还价。',
        ['阿梅', '鱼怎么卖？'],
        ['老周', '十二一斤，不还价。'],
      ),
      M(
        '小宝：妈，我饿！阿梅：等会儿。老周：来，叔给你个包子。',
        ['小宝', '妈，我饿！'],
        ['阿梅', '等会儿。'],
        ['老周', '来，叔给你个包子。'],
      ),
      N('小宝咬了一大口，油顺着下巴往下滴。', '小宝'),
    ],
  },
  '7动作括号在前': {
    characters: [
      ['苏念', []],
      ['傅司年', []],
    ],
    lines: [
      H('1. 傅氏集团 总裁办公室 日 内', '傅氏集团 总裁办公室', '日', 'interior'),
      D('（推门而入）苏念：傅司年，你给我说清楚！', '苏念', false, '傅司年，你给我说清楚！'),
      D('（头也不抬）傅司年：出去。', '傅司年', false, '出去。'),
      D('（把照片摔在桌上）苏念：这个孩子，是谁的？', '苏念', false, '这个孩子，是谁的？'),
      D('傅司年 OS：她怎么会有这张照片？', '傅司年', true, '她怎么会有这张照片？'),
      D('（沉默片刻）傅司年：不是你想的那样。', '傅司年', false, '不是你想的那样。'),
    ],
  },
  '8群演和引号套引号': {
    characters: [
      ['江月', []],
      ['主持人', []],
      ['记者甲', []],
      ['记者乙', []],
    ],
    lines: [
      H('1-1 发布会现场 日 内', '发布会现场', '日', 'interior'),
      N('闪光灯连成一片，江月站在台前，面无表情。', '江月'),
      D('主持人：下面请江小姐发言。', '主持人'),
      D('记者甲：江小姐，网上说“你抄袭了‘归鸟’的设计”，是真的吗？', '记者甲'),
      D('记者乙：请正面回答！', '记者乙'),
      D('江月：我只说一句——“清者自清”，这四个字，我还给你们。', '江月'),
      D('江月：下面这段录音，请大家听完。', '江月'),
      D('江月：听完再写稿。', '江月'),
      N('江月按下播放键，全场哗然。', '江月'),
    ],
  },
  '9长台词': {
    characters: [
      ['顾言', []],
      ['林小雨', []],
    ],
    lines: [
      H('1-1 天台 夜 外', '天台', '夜', 'exterior'),
      N('顾言站在护栏边，风把他的领带吹得翻飞。', '顾言'),
      D(
        '顾言：小时候我爸跟我说，人这一辈子，最怕的不是没钱，也不是没本事，最怕的是你明明知道那是错的，却还是要装作什么都没看见，一直装到自己都信了为止。',
        '顾言',
      ),
      D('林小雨：所以你今天叫我来，就是想告诉我，三年前那场车祸不是意外，对吗？', '林小雨'),
      D('顾言：对。', '顾言'),
      D(
        '林小雨：那你为什么现在才说？你知不知道我妈临走之前，还在念叨你的名字，还说你是个好孩子！',
        '林小雨',
      ),
      D('顾言：因为开车的人，是我爸。', '顾言'),
    ],
  },
  '10娱乐圈导演演员': {
    characters: [
      ['导演', []],
      ['许诺', []],
      ['演员', []],
    ],
    lines: [
      H('1-1 片场 日 内', '片场', '日', 'interior'),
      N('许诺吊着威亚，从三米高的地方摔下来。', '许诺'),
      D('导演：卡！谁让你停的？', '导演'),
      D('演员：导演，她流血了！', '演员'),
      D('导演：再来一条。', '导演'),
      D('许诺：我可以的。', '许诺'),
      N('3-5 个群演围上来，把许诺扶起', '许诺'),
    ],
  },
  '11姓名绰号': {
    characters: [
      ['陈大海', ['海哥', '老陈']],
      ['刘芳', ['芳姐', '阿芳']],
      ['二狗', []],
    ],
    lines: [
      H('1-1 夜市大排档 夜 外', '夜市大排档', '夜', 'exterior'),
      N('海哥光着膀子颠勺，火苗窜起一人高。', '陈大海'),
      D('二狗：海哥，来份炒河粉，多放辣！', '二狗'),
      D('陈大海：好嘞！', '陈大海'),
      N('阿芳端着啤酒过来，用胳膊肘撞了撞老陈。', '刘芳', '陈大海'),
      D('刘芳：陈大海，收你的钱去。', '刘芳'),
      D('海哥：你收，你收，咱家你管钱。', '陈大海'),
      D('芳姐：就你嘴甜。', '刘芳'),
    ],
  },
  '12没有冒号的台词': {
    characters: [
      ['阿诚', []],
      ['小满', []],
    ],
    lines: [
      H('1-1 小镇车站 清晨 外', '小镇车站', '清晨', 'exterior'),
      N('雾气还没散，阿诚蹲在站台边抽烟。', '阿诚'),
      D('小满　　哥，你真要走啊？', '小满', false, '哥，你真要走啊？'),
      D('阿诚　　嗯，去南边挣大钱。', '阿诚', false, '嗯，去南边挣大钱。'),
      D('小满　　那你什么时候回来？', '小满', false, '那你什么时候回来？'),
      N('阿诚把烟头踩灭，没有回答。', '阿诚'),
    ],
  },

  A时间地点人物式: {
    characters: [
      ['林晚', []],
      ['陆沉', []],
      ['护士', []],
    ],
    lines: [
      F('第1集 重逢'),
      F('时间：夜'),
      H('地点：林家老宅', '林家老宅', '夜'),
      F('人物：林晚'),
      N('林晚接起电话，脸色一下白了。', '林晚'),
      D('林晚：哪家医院？', '林晚'),
      F('时间：当晚'),
      H('地点：医院走廊', '医院走廊', '当晚'),
      F('人物：林晚、陆沉、护士'),
      N('林晚一路跑来，撞进陆沉怀里。', '林晚', '陆沉'),
      D('陆沉：别怕，有我。', '陆沉'),
      D('护士：家属请在外面等。', '护士'),
      F('时间：次日清晨'),
      H('地点：急诊室', '急诊室', '次日清晨'),
      F('人物：林晚、陆沉'),
      N('陆沉靠在墙边睡着了，手里还攥着缴费单。', '陆沉'),
      D('林晚（轻声）：谢谢你。', '林晚'),
    ],
  },
  B第N场只写地点: {
    characters: [
      ['许诺', []],
      ['周叙', []],
    ],
    lines: [
      H('第一场 拍卖行', '拍卖行'),
      N('许诺举起号牌，全场安静。', '许诺'),
      D('许诺：三千万。', '许诺'),
      H('第二场 走廊', '走廊'),
      N('周叙拦住许诺的去路。', '周叙', '许诺'),
      D('周叙：你哪来的钱？', '周叙'),
      D('许诺：与你无关。', '许诺'),
      H('第三场 地下停车场', '地下停车场'),
      N('许诺拉开车门，手在发抖。', '许诺'),
      D('许诺（OS）：只差最后一步。', '许诺', true),
    ],
  },
  C系统流奖励: {
    characters: [
      ['叶凡', []],
      ['系统', []],
      ['王少', []],
    ],
    lines: [
      H('1-1 酒店大堂 夜 内', '酒店大堂', '夜', 'interior'),
      N('叶凡被两个保安架着往外拖。', '叶凡'),
      D('系统：叮！新任务。任务：让王少道歉。奖励：现金一百万。', '系统', true),
      D('叶凡：王少，给我道歉。', '叶凡'),
      D('王少：你算什么东西？', '王少'),
      N('叶凡抬手，酒店的灯全灭了。', '叶凡'),
      D('王少：对、对不起！', '王少'),
      D('系统：叮！任务完成。奖励：现金一百万。惩罚：无。', '系统', true),
      D('叶凡：下一个任务呢？', '叶凡'),
    ],
  },
  D直播: {
    characters: [
      ['林晚', []],
      ['陆沉', []],
    ],
    lines: [
      H('1-1 直播间 日 内', '直播间', '日', 'interior'),
      N('补光灯亮起，林晚理了理头发。', '林晚'),
      D('林晚对着镜头：家人们，今天我要说一件事。', '林晚'),
      X('弹幕：主播快说！'),
      D('林晚看着手机屏幕：不可能……这是谁发的？', '林晚'),
      N('门被推开，陆沉站在门口。', '陆沉'),
      D('陆沉：我发的。', '陆沉'),
      D('林晚回头看镜头：直播先到这里。', '林晚'),
    ],
  },
  E转述: {
    characters: [
      ['阿梅', []],
      ['老周', []],
    ],
    lines: [
      H('1-1 小面馆 傍晚 内', '小面馆', '傍晚', 'interior'),
      N('阿梅趴在桌上，老周端来一碗面。', '阿梅', '老周'),
      D('阿梅：我问他爱不爱我。他说：“不知道。”', '阿梅'),
      D('老周：那你怎么说？', '老周'),
      D('阿梅：我就笑了。我说：“那算了。”', '阿梅'),
      D('老周：你妈昨天来过。她说：“让阿梅回家。”', '老周'),
      D('阿梅：两个条件。第一：不许提他。第二：给我加个蛋。', '阿梅'),
    ],
  },
  F一行多人: {
    characters: [
      ['小宝', []],
      ['阿梅', []],
      ['老周', []],
    ],
    lines: [
      H('1-1 菜市场 早晨 外', '菜市场', '早晨', 'exterior'),
      F('人物：小宝、阿梅、老周'),
      N('小宝蹲在鱼盆前，伸手去戳。', '小宝'),
      M(
        '阿梅：别碰！小宝：它动了！老周（笑）：活的当然动。',
        ['阿梅', '别碰！'],
        ['小宝', '它动了！'],
        ['老周', '活的当然动。'],
      ),
      M(
        '阿梅：怎么卖？　老周：十二。　阿梅：便宜点。',
        ['阿梅', '怎么卖？'],
        ['老周', '十二。'],
        ['阿梅', '便宜点。'],
      ),
      D('老周：时间：明早六点。地点：老地方。给你留最大的。', '老周'),
      N('小宝把手缩回来，甩了阿梅一脸水。', '小宝', '阿梅'),
    ],
  },
  G片场人名和说明: {
    characters: [
      ['导演', []],
      ['作者', []],
      ['苏念', []],
    ],
    lines: [
      H('1-1 摄影棚 日 内', '摄影棚', '日', 'interior'),
      X('道具：旧车票、透明伞'),
      X('提示：本场光线偏冷'),
      N('导演坐在监视器后，苏念站在雨幕里。', '导演', '苏念'),
      D('导演：卡！情绪不对。', '导演'),
      D('苏念：对不起，再来一条。', '苏念'),
      D('作者：这句台词，我写了三个晚上。', '作者'),
      H('1-2 化妆间 夜 内', '化妆间', '夜', 'interior'),
      X('道具：剧本'),
      X('提示：镜子里不要穿帮'),
      N('苏念对着镜子卸妆，作者推门进来。', '苏念', '作者'),
      D('作者：明天那场，你就当是在跟我说。', '作者'),
      D('苏念：你想听什么？', '苏念'),
    ],
  },
  H群演和相近的名字: {
    characters: [
      ['林晚', []],
      ['林晚晴', []],
      ['王总', []],
      ['王总助理', []],
      ['陆沉手下', []],
      ['保镖甲', []],
      ['保镖乙', []],
      ['沈惊鸿', []],
    ],
    lines: [
      H('1-1 宴会厅 夜 内', '宴会厅', '夜', 'interior'),
      N('林晚和林晚晴站在香槟塔旁，王总举杯走来。', '林晚', '林晚晴', '王总'),
      D('王总：林小姐，赏个脸？', '王总'),
      D('林晚晴：姐姐不喝酒。', '林晚晴'),
      D('王总助理：王总，时间到了。', '王总助理'),
      D('保镖甲：让一让！', '保镖甲'),
      D('保镖乙：都退后！', '保镖乙'),
      D('陆沉手下：陆总请林小姐过去。', '陆沉手下'),
      D('沈惊鸿：慢着。', '沈惊鸿'),
      D('林晚：我自己会走。', '林晚'),
      D('沈惊鸿冷笑：你走得了吗？', '沈惊鸿'),
      D('林晚晴冷笑：试试。', '林晚晴'),
    ],
  },
  I正常的一分钟: {
    characters: [
      ['沈砚', []],
      ['苏晚', []],
      ['老掌柜', ['掌柜']],
    ],
    lines: [
      F('第1集 当铺'),
      H('1-1 当铺 夜 内', '当铺', '夜', 'interior'),
      F('人物：沈砚、苏晚、老掌柜'),
      N('雨点敲着窗棂，老掌柜拨着算盘。', '老掌柜'),
      N('门帘掀开，苏晚浑身湿透，怀里抱着一只木匣。', '苏晚'),
      D('苏晚：掌柜的，当东西。', '苏晚'),
      D('老掌柜：（头也不抬）死当活当？', '老掌柜'),
      D('苏晚：死当。', '苏晚'),
      N('老掌柜打开木匣，手停在半空。匣子里是一支断了的玉簪。', '老掌柜'),
      D('老掌柜（OS）：这是沈家的东西。', '老掌柜', true),
      H('1-2 当铺后院 夜 外', '当铺后院', '夜', 'exterior'),
      N('沈砚站在廊下，听见前厅的说话声，猛地转身。', '沈砚'),
      D('沈砚：她来了？', '沈砚'),
      D('老掌柜：来了，还带着那支簪子。', '老掌柜'),
      N('沈砚冲进雨里，木门在身后哐当一声。', '沈砚'),
      H('1-3 长街 夜 外', '长街', '夜', 'exterior'),
      N('苏晚撑着破伞走远，沈砚追到街口。', '苏晚', '沈砚'),
      D('沈砚：苏晚！', '沈砚'),
      N('苏晚停住脚步，没有回头。', '苏晚'),
      D('苏晚：沈公子，簪子我当了，人我也当了。', '苏晚'),
      D('沈砚：我赎。', '沈砚'),
    ],
  },

  J小说体无称呼: {
    characters: [
      ['沈砚', []],
      ['苏晚', []],
    ],
    lines: [
      H('第一章 书房', '书房'),
      M(
        '“你终于来了。”苏晚放下茶杯，“我等了三年。”',
        ['苏晚', '你终于来了。'],
        ['苏晚', '我等了三年。'],
      ),
      N('沈砚没有说话，手按在剑柄上。', '沈砚'),
      M('“账册呢？”', ['沈砚', '账册呢？']),
      M('苏晚笑了，指指身后：“在火里。”', ['苏晚', '在火里。']),
      N('桌上摆着一本《归鸟》，旁边写着“赠故人”三个字。'),
    ],
  },
  K台词以引号词开头: {
    characters: [
      ['江月', []],
      ['记者', []],
    ],
    lines: [
      H('1-1 发布会 日 内', '发布会', '日', 'interior'),
      D('记者：“归鸟”这个名字，是您起的吗？', '记者', false, '“归鸟”这个名字，是您起的吗？'),
      D(
        '江月：“清者自清”，这四个字我还给你们。别再来了。',
        '江月',
        false,
        '“清者自清”，这四个字我还给你们。别再来了。',
      ),
      N('全场哗然，江月起身离席。', '江月'),
    ],
  },
  L冒号离开头很远: {
    characters: [
      ['林晚', []],
      ['陆沉', []],
    ],
    lines: [
      H('1-1 书房 夜 内', '书房', '夜', 'interior'),
      D('陆沉把那份签好字的离婚协议推到她面前，头也不抬地说：签字。', '陆沉'),
      D('林晚拿起笔，又慢慢放下，看着他的眼睛一字一句地问：你爱过我吗？', '林晚'),
      N('窗外一声闷雷。'),
    ],
  },
  M编号的群演: {
    characters: [
      ['路人1', []],
      ['路人2', []],
      ['小贩', []],
    ],
    lines: [
      H('1-1 夜市 夜 外', '夜市', '夜', 'exterior'),
      N('小贩支起摊子，热气腾腾。', '小贩'),
      D('路人1：3块钱一个？', '路人1'),
      D('路人2：2块卖不卖？', '路人2'),
      D('小贩：5块两个，不讲价。', '小贩'),
    ],
  },
  N中间有动作括号: {
    characters: [
      ['林晚', []],
      ['陆沉', []],
    ],
    lines: [
      H('1-1 客厅 夜 内', '客厅', '夜', 'interior'),
      D('林晚：（冷笑）你配吗？（把戒指扔过去）还给你！', '林晚'),
      D('陆沉（拦住她）：别走。（停顿）我错了。', '陆沉'),
      D('林晚：晚了。（转身）', '林晚'),
    ],
  },
  O英文好莱坞: {
    characters: [
      ['MARY', []],
      ['JOHN', []],
    ],
    lines: [
      H('INT. KITCHEN - NIGHT', 'KITCHEN', 'NIGHT', 'interior'),
      N('MARY stands by the sink. JOHN enters.', 'MARY', 'JOHN'),
      D("MARY: You're late. Again.", 'MARY'),
      D("JOHN: Traffic was a nightmare, I'm sorry.", 'JOHN'),
      D('MARY (V.O.): He was lying, of course.', 'MARY', true),
    ],
  },
  '28台词在冒号前面': {
    characters: [
      ['陆沉', []],
      ['林晚', []],
    ],
    lines: [
      H('1-1 走廊 夜 内', '走廊', '夜', 'interior'),
      M('“走吧”，陆沉说：“车在外面。”', ['陆沉', '走吧'], ['陆沉', '车在外面。']),
      M('“别碰我”林晚后退一步，冷笑：“脏。”', ['林晚', '别碰我'], ['林晚', '脏。']),
      M('林晚喊“救命”，陆沉回头：“谁？”', ['林晚', '救命'], ['陆沉', '谁？']),
    ],
  },
};

/** 5 秒念得完的长度：一句 20 个字，两句 17 个字。 */
function cut(words: string): string[] {
  const pieces: string[] = [];
  for (const [part] of words.matchAll(/[^，。！？；,.!?;]*[，。！？；,.!?;…—]*/g)) {
    const last = pieces.at(-1);
    if (part === '') continue;
    if (last !== undefined && (last + part).length <= 20) pieces[pieces.length - 1] = last + part;
    else pieces.push(part);
  }
  return pieces.map((piece) => piece.trim());
}

/** 实际说出来的话，从原文里照抄。括号里的动作不念，前后分成两句。 */
export const saidIn = ({ t, say = [] }: MarkedLine): { speaker: string; words: string }[] =>
  say.flatMap(([speaker, quote]) =>
    (quote === null ? t.slice(t.search(/[：:]/) + 1).split(/[（(][^）)]*[）)]/) : [quote])
      .map((words) => ({ speaker, words: words.trim() }))
      .filter(({ words }) => words !== ''),
  );

/** 完全照提示词、全部答对的回答。 */
export function correctAnswer({ characters, lines }: MarkedScript): BreakdownAnswer {
  type Scene = BreakdownAnswer['scenes'][number];
  type Shot = Scene['shots'][number];
  const { shapes } = readSource(lines.map(({ t }) => t));
  const scenes: Scene[] = [];
  const withoutShot: BreakdownAnswer['withoutShot'] = [];
  const notDialogue: number[] = [];
  let used = 0;
  const addShot = (shot: Partial<Shot>): Shot => {
    if (scenes.length === 0) scenes.push({ location: null, time: '', setting: null, shots: [] });
    const added: Shot = {
      paragraphs: [],
      size: 'medium',
      camera: 'static',
      action: '',
      cast: [],
      lines: [],
      ...shot,
    };
    scenes.at(-1)?.shots.push(added);
    used = 0;
    return added;
  };
  for (const [index, line] of lines.entries()) {
    const paragraph = index + 1;
    const { t, h, fmt, skip, cast, act } = line;
    if (h) {
      scenes.push({ location: h[0], time: h[1], setting: h[2], shots: [] });
      withoutShot.push({ paragraph, why: 'heading' });
    } else if (fmt) {
      const why = /^人物/.test(t) ? 'cast' : /^时间/.test(t) ? 'heading' : 'title';
      withoutShot.push({ paragraph, why });
    } else if (skip) {
      withoutShot.push({ paragraph, why: 'note' });
    } else if (cast) {
      addShot({ paragraphs: [paragraph], action: t.replace(/^△\s*/, ''), cast });
      const shape = shapes[index];
      if (shape && possibleSpeech(t, shape).length > 0) notDialogue.push(paragraph);
    }
    for (const [at, { speaker, words }] of saidIn(line).entries()) {
      const offscreen = (line.say?.[at] ?? line.say?.[0])?.[2] ?? false;
      const isWhole = words === t.slice(t.search(/[：:]/) + 1).trim();
      const pieces = words.length <= 20 ? [words] : cut(words);
      for (const piece of pieces) {
        let shot = scenes.at(-1)?.shots.at(-1);
        const length = used + piece.length;
        if (!shot || shot.lines.length >= 2 || length > (shot.lines.length > 0 ? 17 : 20)) {
          shot = addShot({ action: act ?? (offscreen ? `${speaker}沉默` : `${speaker}开口说话`) });
        }
        used += piece.length;
        if (!shot.paragraphs.includes(paragraph)) shot.paragraphs.push(paragraph);
        const quote = isWhole && pieces.length === 1 && /[：:]/.test(t) ? null : piece;
        shot.lines.push({ paragraph, quote, speaker, tone: '', offscreen });
        const seen = characters.map(([name]) => name).filter((name) => act?.includes(name));
        for (const name of [...(offscreen ? [] : [speaker]), ...seen]) {
          if (!shot.cast.includes(name)) shot.cast.push(name);
        }
      }
    }
  }
  return {
    characters: characters.map(([name, aliases]) => ({ name, aliases })),
    props: [],
    scenes,
    withoutShot,
    notDialogue,
  };
}
