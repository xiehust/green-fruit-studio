import { MINIMAX_SITE_LABELS, type MinimaxSite, usdCentsToCents } from '@green-fruit/shared';
import type { ImageEndpoint, ImageModel } from '../image.ts';
import { MINIMAX } from './sites.ts';

/**
 * MiniMax-H3-Image：看得懂中文，能同时看几张参考图，按编号说明各有什么用。依据见 docs/research/minimax-api.md 的
 * “图片”。带参考图时它一定会改写提示词，关不掉，改成了什么会一起返回。
 */
export const H3_IMAGE = 'MiniMax-H3-Image';

/** 每百万个 token 多少分：文字、送去的图、画出来的图。 */
interface Prices {
  text: number;
  input: number;
  output: number;
}
const PRICES: Record<MinimaxSite, Prices> = {
  cn: { text: 1500, input: 1000, output: 2500 },
  intl: {
    text: usdCentsToCents(230),
    input: usdCentsToCents(150),
    output: usdCentsToCents(380),
  },
};
const centsOf = (site: MinimaxSite, { text, input, output }: Prices) => {
  const prices = PRICES[site];
  return Math.ceil(
    (text * prices.text + input * prices.input + output * prices.output) / 1_000_000,
  );
};

/** 画一张 2K 的图，送一张 1K 的图，各是多少个 token。官方例子里是 4080；1K 的从官方参考价的差价算出，正好和大小成比例。 */
const PICTURE = { input: 5350, output: 4080 };
/**
 * 报价按这么多 token 算，两个站点同一份。文字的包括模型自己改写提示词用掉的，占得不少，官方没有写怎么算，所以照
 * 2026-12-30 在国内站真的花掉的倒推，再多留一两分，宁可报高：三视图 0.19 到 0.20 元，全景 0.18 元，其他角度 0.20 元，
 * 在一张 2K 的图上改（EDIT_FIT）0.23 元，每多带一张 1K 的参考图（REFERENCE_FIT）0.05 元。结算按实际用量。
 */
const ESTIMATES = {
  sheet: { ...PICTURE, text: 4250 },
  wide: { ...PICTURE, text: 2900 },
  other: { ...PICTURE, text: 4250 },
  edit: { ...PICTURE, input: 10_000, text: 3150 },
  reference: { text: 0, input: 5000, output: 0 },
};
const PRICE_NOTES: Record<MinimaxSite, string> = {
  cn: '按用量收费，照实际花过的估，多带一张参考图另加约 0.05 元',
  intl: '按用量收费，照国内站实际花过的估，按 1 美元 = 8 元算',
};

const labelOf = (site: MinimaxSite) =>
  site === 'cn' ? H3_IMAGE : `${H3_IMAGE}（${MINIMAX_SITE_LABELS[site]}）`;

/** 两个站点的编号一样，换了站点不用重新选；名字不一样，任务才分得清是在哪里花的钱。 */
export function minimaxImage(site: MinimaxSite): ImageModel {
  const endpoint = (kind: keyof typeof ESTIMATES): ImageEndpoint => ({
    model: H3_IMAGE,
    label: labelOf(site),
    cents: centsOf(site, ESTIMATES[kind]),
  });
  return {
    id: 'minimax:h3-image',
    label: labelOf(site),
    simulated: false,
    free: false,
    protocol: 'minimax',
    referenceCents: centsOf(site, ESTIMATES.reference),
    region: MINIMAX_SITE_LABELS[site],
    priceNote: PRICE_NOTES[site],
    consoleUrl: MINIMAX[site].consoleUrl,
    uploadNote: `描述和参考图会随请求发给 MiniMax（${MINIMAX_SITE_LABELS[site]}）。官方没有写保留多久；它的协议写着，可以用送去的和画出来的内容改进服务。`,
    operations: {
      ...{ sheet: endpoint('sheet'), place: endpoint('wide'), angle: endpoint('other') },
      ...{ recolor: endpoint('edit'), edit: endpoint('edit') },
    },
  };
}

/** 2K 的图官方例子里是 4080 个 token。少到这个数以下，说明用量没有给全。 */
const OUTPUT_TOKENS_MIN = 1000;

/** 图片的用量。没有给，或者少得离谱时返回 null，按报价记。太多的由后台封顶。 */
export function imageCents(site: MinimaxSite, usage: unknown): number | null {
  const { input_tokens_details: sent, output_tokens_details: made } = (usage ?? {}) as Record<
    string,
    Record<string, unknown> | undefined
  >;
  const counts = [sent?.text_tokens, sent?.image_tokens, made?.image_tokens];
  if (!counts.every((count) => Number.isSafeInteger(count) && (count as number) >= 0)) return null;
  const [text = 0, input = 0, output = 0] = counts as number[];
  if (output < OUTPUT_TOKENS_MIN || input === 0) return null;
  return centsOf(site, { text, input, output });
}
