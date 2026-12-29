import {
  hasSheet,
  SHEET_CELLS,
  SHEET_FIGURES,
  SHEET_HAIRS,
  SHEET_OUTFITS,
  SHEET_SIZE,
  type SheetChoice,
} from '@green-fruit/shared';
import { both } from './heads.ts';
import { at, ellipse, line, path, rectangle, tag } from './svg.ts';

/**
 * 角色三视图的底图：正面全身、侧面全身、脸部特写横排成一张，请图片模型照着它的结构出图。
 *
 * 只要清楚的轮廓线和平涂的灰色，没有花纹、颜色和饰物：底图里有什么，出来的图就跟着有什么。三格的位置
 * 固定，所以出好之后按格子裁开就是三张。
 *
 * 版式由真接口试出来：格子窄、中间有一条线，才不会在空隙里多画一个人。
 */
const DIVIDER = 4;

/** 全部底图。男人没有裙子。 */
export const SHEETS: readonly SheetChoice[] = SHEET_FIGURES.flatMap((figure) =>
  SHEET_OUTFITS.flatMap((outfit) => SHEET_HAIRS.map((hair) => ({ figure, outfit, hair }))),
).filter(hasSheet);

const PAPER = '#dcdcdc';
const INK = '#1c1c1c';
const SKIN = '#f1f1f1';
const CLOTH = '#b9b9b9';
const LOWER = '#8f8f8f';
const SHOE = '#5c5c5c';
const HAIR = '#6e6e6e';

/**
 * 一种身材。原点在脸的正中，下巴大约在 104，单位和 heads.ts 一样。宽度都是从中线量起的一半。
 */
interface Build {
  neck: number;
  shoulder: number;
  waist: number;
  hip: number;
  /** 侧面看身体的厚度，也是一半。 */
  depth: number;
  arm: number;
  leg: number;
  shoulderY: number;
  armpitY: number;
  waistY: number;
  hipY: number;
  crotchY: number;
  kneeY: number;
  ankleY: number;
  wristY: number;
  feet: number;
  /** 手和脚的大小。 */
  limb: number;
  jaw: 'soft' | 'square' | 'round';
}

const BUILDS: Record<SheetChoice['figure'], Build> = {
  woman: {
    ...{ neck: 27, shoulder: 128, waist: 84, hip: 112, depth: 74, arm: 29, leg: 47, limb: 1 },
    ...{ shoulderY: 186, armpitY: 296, waistY: 500, hipY: 660, crotchY: 760, kneeY: 1080 },
    ...{ ankleY: 1400, wristY: 742, feet: 1470, jaw: 'soft' },
  },
  man: {
    ...{ neck: 36, shoulder: 168, waist: 120, hip: 122, depth: 90, arm: 38, leg: 56, limb: 1.14 },
    ...{ shoulderY: 200, armpitY: 330, waistY: 580, hipY: 740, crotchY: 840, kneeY: 1190 },
    ...{ ankleY: 1525, wristY: 820, feet: 1600, jaw: 'square' },
  },
  child: {
    ...{ neck: 22, shoulder: 92, waist: 74, hip: 82, depth: 60, arm: 24, leg: 36, limb: 0.74 },
    ...{ shoulderY: 162, armpitY: 238, waistY: 378, hipY: 480, crotchY: 548, kneeY: 748 },
    ...{ ankleY: 940, wristY: 540, feet: 992, jaw: 'round' },
  },
};

/** 带描边的一块。 */
type Pen = (d: string, fill: string) => string;
/** 只描线。 */
type Stroke = (d: string, thin?: boolean) => string;
interface Tools {
  shape: Pen;
  stroke: Stroke;
}
/** 特写放得大，线要按比例变细，三格里的线才一样粗。 */
const toolsFor = (scale: number): Tools => {
  const width = 3.4 / scale;
  return {
    shape: (d, fill) =>
      path(d, fill, { stroke: INK, 'stroke-width': width, 'stroke-linejoin': 'round' }),
    stroke: (d, thin = false) => line(d, INK, thin ? width * 0.6 : width),
  };
};

// ---- 头，正面 ----

const FACES: Record<Build['jaw'], string> = {
  soft: 'M-76,-20 C-78,28 -68,58 -42,82 C-24,97 -9,106 0,106 C9,106 24,97 42,82 C68,58 78,28 76,-20 C76,-90 40,-122 0,-122 C-40,-122 -76,-90 -76,-20Z',
  square:
    'M-76,-20 C-78,30 -72,62 -56,84 C-40,104 -18,116 0,116 C18,116 40,104 56,84 C72,62 78,30 76,-20 C76,-90 40,-122 0,-122 C-40,-122 -76,-90 -76,-20Z',
  round:
    'M-80,-20 C-84,30 -76,62 -50,84 C-30,98 -12,102 0,102 C12,102 30,98 50,84 C76,62 84,30 80,-20 C80,-90 42,-122 0,-122 C-42,-122 -80,-90 -80,-20Z',
};

function faceFront({ shape, stroke }: Tools, { jaw, neck, shoulderY }: Build): string {
  return [
    shape(
      `M${-neck},76 L${-neck - 2},${shoulderY - 28} C${-neck},${shoulderY + 6} ${neck},${shoulderY + 6} ${neck + 2},${shoulderY - 28} L${neck},76Z`,
      SKIN,
    ),
    both(shape('M-73,-4 C-90,-14 -94,8 -88,22 C-86,36 -78,42 -70,36Z', SKIN)),
    shape(FACES[jaw], SKIN),
    both(
      [
        shape('M-56,16 C-48,2 -26,0 -15,16 C-22,29 -46,31 -56,16Z', '#ffffff'),
        ellipse(-35.5, 15, 10, 12, '#4a4a4a'),
        stroke('M-59,16 C-48,-1 -26,-3 -12,15'),
        stroke('M-60,-16 C-48,-26 -30,-25 -16,-17'),
      ].join(''),
    ),
    stroke('M2,40 L7,54 L-3,57', true),
    stroke('M-17,79 C-6,83 6,83 17,79'),
  ].join('');
}

/** 在身体后面的，和盖在脸上面的。 */
interface HairParts {
  behind: string;
  front: string;
}

/** 从额头到耳朵的头发，几种发型都一样：清楚的发际线，几缕刘海往一边分。 */
const FRINGE =
  'M-88,18 C-104,-66 -88,-150 0,-160 C88,-150 104,-66 88,18 C82,-4 78,-26 70,-44 C40,-48 6,-64 -14,-92 C-26,-64 -52,-44 -70,-36 C-78,-22 -82,-4 -88,18Z';

function hairFront({ shape, stroke }: Tools, build: Build, hair: SheetChoice['hair']): HairParts {
  const fringe =
    shape(FRINGE, HAIR) +
    stroke('M-14,-92 C-10,-116 -4,-138 4,-156', true) +
    stroke('M-46,-56 C-42,-92 -30,-124 -12,-148', true) +
    stroke('M50,-54 C48,-90 38,-124 22,-150', true);
  const isCrop = build.jaw === 'square';
  if (hair === 'short' && isCrop) {
    return {
      behind: shape('M-86,-30 L-82,26 L-60,50 L60,50 L82,26 L86,-30Z', HAIR),
      front: fringe,
    };
  }
  // 女人和孩子的短发到下巴，长发到胸前；男人的长发到肩。
  const end = hair === 'short' ? 104 : isCrop ? build.shoulderY + 40 : build.armpitY + 90;
  const out = hair === 'short' ? 104 : 112;
  return {
    behind: shape(
      `M0,-162 C-86,-162 -112,-100 -110,-30 C-110,30 -${out + 4},${end - 60} -${out},${end} C-60,${end + 14} 60,${end + 14} ${out},${end} C${out + 4},${end - 60} 110,30 110,-30 C112,-100 86,-162 0,-162Z`,
      HAIR,
    ),
    front:
      both(
        shape(
          `M-84,-20 C-104,30 -${out + 2},${end - 80} -${out - 2},${end - 4} C-${out - 14},${end + 2} -${out - 26},${end + 2} -${out - 36},${end - 2} C-${out - 38},${end - 80} -80,40 -72,-14Z`,
          HAIR,
        ) + stroke(`M-88,20 C-98,60 -${out - 10},${end - 70} -${out - 16},${end - 14}`, true),
      ) + fringe,
  };
}

// ---- 头，侧面，朝左 ----

/** 脖子先画，下端被领口盖住。 */
function neckSide({ shape }: Tools, { neck, shoulderY }: Build): string {
  const back = neck + 22;
  return shape(
    `M-${neck + 8},98 C-${neck},120 -${neck - 4},${shoulderY - 40} -${neck},${shoulderY + 10} L${back + 6},${shoulderY + 10} L${back},40 L0,40Z`,
    SKIN,
  );
}

function faceSide({ shape, stroke }: Tools): string {
  return [
    shape(
      'M-46,-116 C-68,-92 -77,-58 -76,-26 C-75,-10 -73,0 -73,10 C-76,22 -84,36 -91,46 C-92,52 -86,54 -80,55 C-79,60 -83,64 -84,68 C-83,72 -79,73 -78,75 C-81,78 -82,82 -80,86 C-75,90 -74,93 -74,98 C-72,109 -62,113 -50,111 C-24,105 8,90 24,62 L40,-20 L20,-110Z',
      SKIN,
    ),
    shape('M-70,12 C-66,0 -52,-2 -38,12 C-44,24 -58,28 -66,24Z', '#ffffff'),
    ellipse(-61, 13, 6, 11, '#4a4a4a'),
    stroke('M-73,10 C-66,-6 -48,-6 -32,11'),
    stroke('M-74,-18 C-62,-28 -44,-26 -30,-16'),
    stroke('M-80,75 C-74,76 -70,76 -64,73'),
    shape('M12,-8 C32,-20 42,0 36,16 C32,32 22,42 12,36Z', SKIN),
  ].join('');
}

function hairSide({ shape, stroke }: Tools, build: Build, hair: SheetChoice['hair']): HairParts {
  const isCrop = build.jaw === 'square';
  const cap =
    'M-70,-34 C-92,-104 -50,-164 18,-160 C94,-154 122,-96 116,-30 C114,14 98,46 70,62 C58,40 50,14 46,-10 C36,-20 20,-22 10,-14 C2,-30 -6,-46 -14,-58 C-30,-44 -50,-36 -70,-34Z';
  const strands =
    stroke('M-14,-58 C0,-90 14,-124 20,-158', true) +
    stroke('M46,-10 C62,-50 66,-100 50,-150', true);
  if (hair === 'short' && isCrop) return { behind: '', front: shape(cap, HAIR) + strands };
  const end = hair === 'short' ? 104 : isCrop ? build.shoulderY + 40 : build.armpitY + 90;
  return {
    behind: shape(
      `M20,-150 C100,-150 124,-90 120,-20 C120,40 124,${end - 60} 116,${end} C90,${end + 14} 40,${end + 12} 6,${end} L0,0Z`,
      HAIR,
    ),
    front: [
      shape(
        `M-72,-32 C-92,-104 -50,-164 18,-160 C94,-154 122,-96 118,-30 C116,30 118,${end - 60} 110,${end - 4} C80,${end + 8} 30,${end + 6} 0,${end - 4} C2,${end - 80} -6,40 -8,-20 C-12,-36 -14,-48 -18,-60 C-32,-44 -52,-34 -72,-32Z`,
        HAIR,
      ),
      stroke('M-18,-60 C-2,-92 12,-124 20,-158', true),
      stroke(`M26,-60 C40,10 40,${end - 80} 34,${end - 14}`, true),
      stroke(`M70,-80 C84,0 84,${end - 80} 78,${end - 14}`, true),
    ].join(''),
  };
}

// ---- 身体，正面 ----

const hand = ({ shape, stroke }: Tools, x: number, y: number, size: number) =>
  at(
    x,
    y,
    size,
    shape(
      'M-17,-6 C-22,16 -22,36 -17,54 C-14,72 -8,82 0,82 C8,82 12,72 14,58 C19,44 20,16 17,-6Z',
      SKIN,
    ) +
      shape('M14,4 C26,18 28,36 22,48 C16,46 14,36 12,24Z', SKIN) +
      stroke('M-6,54 L-5,76 M4,54 L4,77', true),
  );

/** 自然垂下的手臂，袖子到手腕。画的是左边那只，另一只翻过去。 */
function armFront({ shape, stroke }: Tools, build: Build): string {
  const { shoulder: s, shoulderY, armpitY, wristY, arm, limb } = build;
  const outer = s + arm * 1.35;
  const wrist = outer - arm * 0.8;
  const elbowY = (armpitY + wristY) / 2;
  return [
    at(0, 0, 1, hand({ shape, stroke }, -wrist, wristY + 4, limb)),
    shape(
      `M${-s + arm},${shoulderY + 6} C${-s - arm * 0.5},${shoulderY + 14} ${-s - arm * 0.9},${armpitY - 30} ${-s - arm},${armpitY + 20} C${-outer + 2},${elbowY} ${-outer},${elbowY + 80} ${-outer - 2},${wristY} L${-outer + arm * 1.6},${wristY + 6} C${-s + arm * 0.8},${elbowY + 60} ${-s + arm * 1.1},${elbowY} ${-s + arm * 1.2},${armpitY + 10}Z`,
      CLOTH,
    ),
    stroke(`M${-outer - 1},${wristY - 26} L${-outer + arm * 1.62},${wristY - 20}`, true),
  ].join('');
}

function legsFront({ shape, stroke }: Tools, build: Build, bare: boolean): string {
  const { hip, waist, leg, waistY, hipY, crotchY, kneeY, ankleY, feet, limb } = build;
  const middle = hip * 0.54;
  const shoe = shape(
    `M${-middle - 26 * limb},${ankleY - 6} L${-middle + 24 * limb},${ankleY - 6} C${-middle + 30 * limb},${feet - 26} ${-middle + 28 * limb},${feet} ${-middle + 16 * limb},${feet} L${-middle - 32 * limb},${feet} C${-middle - 46 * limb},${feet} ${-middle - 40 * limb},${feet - 30} ${-middle - 26 * limb},${ankleY - 6}Z`,
    SHOE,
  );
  const thin = bare ? 0.72 : 1;
  const limbPath = [
    `M${-waist},${waistY} C${-hip},${hipY - 60} ${-hip},${hipY} ${-hip},${hipY + 20}`,
    `C${-hip + 2},${crotchY + 60} ${-middle - leg * thin},${kneeY - 80} ${-middle - leg * 0.86 * thin},${kneeY}`,
    `C${-middle - leg * 0.86 * thin},${kneeY + 110} ${-middle - leg * 0.7 * thin},${ankleY - 80} ${-middle - leg * 0.62 * thin},${ankleY + 6}`,
    `L${-middle + leg * 0.6 * thin},${ankleY + 6}`,
    `C${-middle + leg * 0.7 * thin},${ankleY - 80} ${-middle + leg * 0.8 * thin},${kneeY + 110} ${-middle + leg * 0.8 * thin},${kneeY}`,
    `C${-middle + leg * 0.9},${kneeY - 100} -6,${crotchY + 40} 0,${crotchY} L0,${waistY}Z`,
  ].join(' ');
  return both(
    shoe +
      shape(limbPath, bare ? SKIN : LOWER) +
      (bare
        ? stroke(
            `M${-middle - 14},${kneeY + 6} C${-middle - 4},${kneeY + 14} ${-middle + 6},${kneeY + 14} ${-middle + 14},${kneeY + 6}`,
            true,
          )
        : stroke(
            `M${-middle - leg * 0.6},${ankleY - 14} L${-middle + leg * 0.58},${ankleY - 14}`,
            true,
          )),
  );
}

/** 从领口到下摆的左半边，和它的镜像拼成整件。 */
function torsoFront(build: Build, hemY: number, hem: number): string {
  const { neck, shoulder: s, waist, shoulderY, armpitY, waistY } = build;
  const collar = neck + 10;
  const half = (side: -1 | 1) => [
    `${side * collar},${shoulderY - 38}`,
    `${side * s * 0.72},${shoulderY - 14} ${side * s},${shoulderY - 4} ${side * s},${shoulderY + 24}`,
    `${side * (s - 4)},${armpitY} ${side * (s - 8)},${armpitY + 20} ${side * (s - 12)},${armpitY + 40}`,
    `${side * waist * 1.08},${waistY - 80} ${side * waist * 1.04},${waistY - 30} ${side * waist * 1.04},${waistY}`,
    `${side * hem * 0.96},${(waistY + hemY) / 2} ${side * hem},${hemY - 30} ${side * hem},${hemY}`,
  ];
  const [start, shoulderCurve, armpitCurve, waistCurve, hemCurve] = half(-1);
  /** 另一边从下往上走，所以控制点要倒过来。 */
  const back = (curve: string | undefined, from: string | undefined) => {
    const [one = '', two = ''] = (curve ?? '').split(' ');
    return `C${two} ${one} ${from?.split(' ').at(-1)}`;
  };
  const right = half(1);
  return [
    `M${start}`,
    ...[shoulderCurve, armpitCurve, waistCurve, hemCurve].map((curve) => `C${curve}`),
    `C${-hem / 2},${hemY + 12} ${hem / 2},${hemY + 12} ${hem},${hemY}`,
    back(right[4], right[3]),
    back(right[3], right[2]),
    back(right[2], right[1]),
    back(right[1], right[0]),
    `C${collar - 8},${shoulderY + 6} ${-collar + 8},${shoulderY + 6} ${-collar},${shoulderY - 38}Z`,
  ].join(' ');
}

function bodyFront(tools: Tools, build: Build, outfit: SheetChoice['outfit']): string {
  const { shape, stroke } = tools;
  const { neck, waist, hip, shoulderY, armpitY, waistY, hipY, crotchY, kneeY } = build;
  const arms = both(armFront(tools, build));
  const neckline = stroke(
    `M${-neck - 10},${shoulderY - 24} C${-neck},${shoulderY + 16} ${neck},${shoulderY + 16} ${neck + 10},${shoulderY - 24}`,
    true,
  );
  if (outfit === 'coat') {
    const hemY = kneeY - 60;
    const lapelEnd = armpitY + 40;
    return [
      legsFront(tools, build, false),
      arms,
      shape(torsoFront(build, hemY, hip * 1.42), CLOTH),
      neckline,
      both(
        shape(
          `M${-neck - 12},${shoulderY - 40} L${-neck - 44},${shoulderY - 6} L${-neck - 40},${shoulderY + 44} L${-neck - 18},${shoulderY + 54} L0,${lapelEnd} L${-neck + 4},${shoulderY + 6}Z`,
          CLOTH,
        ),
      ),
      stroke(`M0,${lapelEnd} L0,${hemY + 8}`),
    ].join('');
  }
  if (outfit === 'skirt') {
    const hemY = kneeY - 70;
    const wide = hip * 1.62;
    return [
      legsFront(tools, build, true),
      arms,
      shape(
        `M${-waist * 1.02},${waistY - 6} C${-hip * 1.1},${hipY - 40} ${-wide},${hemY - 160} ${-wide},${hemY} C${-wide / 2},${hemY + 18} ${wide / 2},${hemY + 18} ${wide},${hemY} C${wide},${hemY - 160} ${hip * 1.1},${hipY - 40} ${waist * 1.02},${waistY - 6}Z`,
        LOWER,
      ),
      both(
        stroke(
          `M${-waist * 0.45},${waistY + 50} C${-hip * 0.6},${crotchY} ${-wide * 0.5},${hemY - 80} ${-wide * 0.52},${hemY + 4}`,
          true,
        ),
      ),
      shape(torsoFront(build, waistY + 14, waist * 1.04), CLOTH),
      neckline,
    ].join('');
  }
  const hemY = hipY - 10;
  return [
    legsFront(tools, build, false),
    arms,
    shape(torsoFront(build, hemY, hip * 1.03), CLOTH),
    neckline,
    stroke(
      `M${-hip * 1.02},${hemY - 26} C${-hip / 2},${hemY - 14} ${hip / 2},${hemY - 14} ${hip * 1.02},${hemY - 26}`,
      true,
    ),
  ].join('');
}

// ---- 身体，侧面，朝左 ----

/** isCovered：上面盖着外套或裙子，从大腿画起，不然会从腰后面露出来。 */
function legsSide(
  { shape, stroke }: Tools,
  build: Build,
  { bare = false, isCovered = false } = {},
): string {
  const { depth, leg, waistY, hipY, crotchY, kneeY, ankleY, feet, limb } = build;
  const thin = bare ? 0.76 : 1;
  const one = (shift: number) => {
    const x = 8 + shift;
    const w = leg * thin;
    return [
      shape(
        `M${x - 22 * limb},${ankleY - 8} L${x + 30 * limb},${ankleY - 8} C${x + 40 * limb},${feet - 24} ${x + 36 * limb},${feet} ${x + 26 * limb},${feet} L${x - 78 * limb},${feet} C${x - 92 * limb},${feet - 8} ${x - 80 * limb},${feet - 30} ${x - 50 * limb},${feet - 38}Z`,
        SHOE,
      ),
      shape(
        `${isCovered ? `M${-depth * 0.6},${crotchY} C${-depth * 0.6},${crotchY + 20} ${-depth * 0.6},${crotchY + 40}` : `M${-depth * 0.7 + shift},${waistY} C${-depth * 0.86 + shift},${hipY} ${-depth * 0.8 + shift},${crotchY + 40}`} ${x - w * 0.95},${kneeY - 40} C${x - w * 0.86},${kneeY + 60} ${x - w * 0.6},${ankleY - 90} ${x - w * 0.56},${ankleY + 4} L${x + w * 0.62},${ankleY + 4} C${x + w * 0.8},${ankleY - 120} ${x + w * 0.96},${kneeY + 80} ${x + w * 0.84},${kneeY} ${isCovered ? `L${depth * 0.6 + shift},${crotchY}Z` : `C${x + w},${crotchY + 100} ${depth * 1.02},${crotchY} ${depth * 1.02},${hipY} L${depth * 0.72},${waistY}Z`}`,
        bare ? SKIN : LOWER,
      ),
      bare ? '' : stroke(`M${x - w * 0.56},${ankleY - 14} L${x + w * 0.62},${ankleY - 14}`, true),
    ].join('');
  };
  return one(16) + one(0);
}

function armSide(tools: Tools, build: Build): string {
  const { shape, stroke } = tools;
  const { shoulderY, armpitY, wristY, arm, limb } = build;
  const elbowY = (armpitY + wristY) / 2;
  const w = arm * 1.12;
  const x = 12;
  return [
    hand(tools, x - 20, wristY + 4, limb),
    shape(
      `M${x},${shoulderY - 4} C${x - w * 1.5},${shoulderY} ${x - w * 1.3},${armpitY} ${x - w * 1.12},${armpitY + 40} C${x - w},${elbowY} ${x - w - 6},${elbowY + 40} ${x - w * 0.8 - 22},${wristY} L${x + w * 0.8 - 18},${wristY + 6} C${x + w},${elbowY + 60} ${x + w * 1.1},${elbowY} ${x + w * 1.16},${armpitY + 40} C${x + w * 1.4},${armpitY} ${x + w * 1.5},${shoulderY} ${x},${shoulderY - 4}Z`,
      CLOTH,
    ),
    stroke(`M${x - w * 0.84 - 19},${wristY - 26} L${x + w * 0.84 - 15},${wristY - 20}`, true),
  ].join('');
}

function torsoSide(build: Build, hemY: number, front: number, back: number): string {
  const { neck, depth, shoulderY, armpitY, waistY } = build;
  return [
    `M${-neck - 8},${shoulderY - 34}`,
    `C${-depth * 0.8},${shoulderY} ${-depth},${armpitY - 20} ${-depth},${armpitY + 30}`,
    `C${-depth},${waistY - 100} ${-depth * 0.8},${waistY - 50} ${-depth * 0.78},${waistY}`,
    `C${-depth * 0.8},${(waistY + hemY) / 2} ${-front},${hemY - 40} ${-front},${hemY}`,
    `C${-front / 2},${hemY + 10} ${back / 2},${hemY + 10} ${back},${hemY}`,
    `C${back},${hemY - 40} ${depth * 0.86},${(waistY + hemY) / 2} ${depth * 0.8},${waistY}`,
    `C${depth * 0.84},${waistY - 80} ${depth * 1.16},${armpitY + 60} ${depth * 1.14},${armpitY}`,
    `C${depth * 1.1},${shoulderY + 20} ${neck + 50},${shoulderY - 20} ${neck + 32},${shoulderY - 44}`,
    `C${neck},${shoulderY - 18} ${-neck + 10},${shoulderY - 14} ${-neck - 8},${shoulderY - 34}Z`,
  ].join(' ');
}

function bodySide(tools: Tools, build: Build, outfit: SheetChoice['outfit']): string {
  const { shape, stroke } = tools;
  const { depth, neck, shoulderY, armpitY, waistY, hipY, kneeY } = build;
  const arm = armSide(tools, build);
  if (outfit === 'coat') {
    const hemY = kneeY - 60;
    return [
      legsSide(tools, build, { isCovered: true }),
      shape(torsoSide(build, hemY, depth * 1.2, depth * 1.42), CLOTH),
      shape(
        `M${-neck - 12},${shoulderY - 42} L${-depth * 0.94},${shoulderY + 40} L${-depth * 0.98},${armpitY + 30} L${-neck - 4},${shoulderY + 40} L${neck + 30},${shoulderY - 12} L${neck + 34},${shoulderY - 50} C${neck},${shoulderY - 24} ${-neck + 6},${shoulderY - 20} ${-neck - 12},${shoulderY - 42}Z`,
        CLOTH,
      ),
      arm,
    ].join('');
  }
  if (outfit === 'skirt') {
    const hemY = kneeY - 70;
    return [
      legsSide(tools, build, { bare: true, isCovered: true }),
      shape(
        `M${-depth * 0.78},${waistY - 6} C${-depth},${hipY - 40} ${-depth * 1.4},${hemY - 160} ${-depth * 1.44},${hemY} C${-depth * 0.6},${hemY + 16} ${depth * 0.8},${hemY + 16} ${depth * 1.6},${hemY} C${depth * 1.5},${hemY - 160} ${depth * 1.16},${hipY - 40} ${depth * 0.8},${waistY - 6}Z`,
        LOWER,
      ),
      stroke(
        `M${-depth * 0.2},${waistY + 60} C${-depth * 0.4},${hipY + 60} ${-depth * 0.5},${hemY - 80} ${-depth * 0.5},${hemY + 6}`,
        true,
      ),
      stroke(
        `M${depth * 0.4},${waistY + 60} C${depth * 0.6},${hipY + 60} ${depth * 0.7},${hemY - 80} ${depth * 0.72},${hemY + 6}`,
        true,
      ),
      shape(torsoSide(build, waistY + 14, depth * 0.78, depth * 0.82), CLOTH),
      arm,
    ].join('');
  }
  const hemY = hipY - 10;
  return [
    legsSide(tools, build),
    shape(torsoSide(build, hemY, depth * 0.94, depth * 1.08), CLOTH),
    stroke(
      `M${-depth * 0.92},${hemY - 26} C${-depth / 2},${hemY - 16} ${depth / 2},${hemY - 16} ${depth * 1.06},${hemY - 26}`,
      true,
    ),
    arm,
  ].join('');
}

// ---- 拼成一张 ----

/** 头顶和脚底离上下边多远。孩子画得矮一些，看得出是孩子。 */
const TOP = 92;
const BOTTOM = 1132;
const TALLEST: Record<SheetChoice['figure'], number> = { woman: 1, man: 1, child: 0.78 };

export function sheet({ figure, outfit, hair }: SheetChoice): string {
  const build = BUILDS[figure];
  const { width, height } = SHEET_SIZE;
  const [frontCell, sideCell, faceCell] = SHEET_CELLS;
  const middleOf = ({ left, width: cell }: (typeof SHEET_CELLS)[number]) => left + cell / 2;
  const tall = (BOTTOM - TOP) * TALLEST[figure];
  const scale = tall / (build.feet + 162);
  const middle = BOTTOM - build.feet * scale;
  const small = toolsFor(scale);
  const close = 1.85;
  const large = toolsFor(close);
  const front = (tools: Tools) => {
    const { behind, front: over } = hairFront(tools, build, hair);
    return behind + bodyFront(tools, build, outfit) + faceFront(tools, build) + over;
  };
  const side = hairSide(small, build, hair);
  return tag(
    'svg',
    { xmlns: 'http://www.w3.org/2000/svg', width, height, viewBox: `0 0 ${width} ${height}` },
    [
      rectangle(0, 0, width, height, PAPER),
      at(middleOf(frontCell), middle, scale, front(small)),
      at(
        middleOf(sideCell),
        middle,
        scale,
        side.behind +
          neckSide(small, build) +
          bodySide(small, build, outfit) +
          faceSide(small) +
          side.front,
      ),
      at(middleOf(faceCell), 560, close, front(large)),
      ...[sideCell, faceCell].map(({ left }) =>
        rectangle(left - DIVIDER, 0, DIVIDER, height, '#000000'),
      ),
    ].join(''),
  );
}
