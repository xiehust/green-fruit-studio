import { MINIMAX_SITE_LABELS, type MinimaxSite, usdCentsToCents } from '@green-fruit/shared';
import type { ImageEndpoint, ImageModel } from '../image.ts';
import { MINIMAX } from './sites.ts';

/**
 * MiniMax-H3-Image：看得懂中文，能同时看几张参考图，按编号说明各有什么用。依据见 docs/research/minimax-api.md 的
 * “图片”。带参考图时它一定会改写提示词，关不掉，改成了什么会一起返回。
 */
export const H3_IMAGE = 'MiniMax-H3-Image';

interface Price {
  /** 送一张 1K 的图（REFERENCE_FIT）、出一张 2K 的图，多少分。官方按用量收费，这是照官方参考价往上取整的。 */
  cents: number;
  /** 每多带一张 1K 的参考图，多多少分。 */
  referenceCents: number;
  /**
   * 在一张 2K 的图上改，送去的就是那张 2K 的（EDIT_FIT），是 1K 的四倍大。官方没有写大图怎么算，按大小成比例估，
   * 宁可报高，结算按实际用量。
   */
  editCents: number;
  /** 每百万个 token 多少分：文字、送去的图、画出来的图。 */
  tokens: { text: number; input: number; output: number };
  note: string;
}
const PRICES: Record<MinimaxSite, Price> = {
  cn: {
    ...{ cents: 18, referenceCents: 5, editCents: 18 + 3 * 5 },
    tokens: { text: 1500, input: 1000, output: 2500 },
    note: '按用量收费，2K 一张约 0.18 元，每多带一张参考图约多 0.05 元，在一张上改约 0.33 元',
  },
  intl: {
    ...{ cents: usdCentsToCents(2.7), referenceCents: usdCentsToCents(0.8) },
    editCents: usdCentsToCents(2.7 + 3 * 0.8),
    tokens: {
      text: usdCentsToCents(230),
      input: usdCentsToCents(150),
      output: usdCentsToCents(380),
    },
    note: '按用量收费，2K 一张约 0.027 美元，每多带一张参考图约多 0.008 美元，在一张上改约 0.051 美元，按 1 美元 = 8 元算',
  },
};

const labelOf = (site: MinimaxSite) =>
  site === 'cn' ? H3_IMAGE : `${H3_IMAGE}（${MINIMAX_SITE_LABELS[site]}）`;

/** 两个站点的编号一样，换了站点不用重新选；名字不一样，任务才分得清是在哪里花的钱。 */
export function minimaxImage(site: MinimaxSite): ImageModel {
  const endpoint: ImageEndpoint = {
    model: H3_IMAGE,
    label: labelOf(site),
    cents: PRICES[site].cents,
  };
  const edit = { ...endpoint, cents: PRICES[site].editCents };
  return {
    id: 'minimax:h3-image',
    label: labelOf(site),
    simulated: false,
    protocol: 'minimax',
    language: 'zh',
    referenceCents: PRICES[site].referenceCents,
    region: MINIMAX_SITE_LABELS[site],
    priceNote: PRICES[site].note,
    retiresOn: null,
    consoleUrl: MINIMAX[site].consoleUrl,
    uploadNote: `描述和参考图会随请求发给 MiniMax（${MINIMAX_SITE_LABELS[site]}）。官方没有写保留多久；它的协议写着，可以用送去的和画出来的内容改进服务。`,
    operations: { sheet: endpoint, place: endpoint, recolor: edit, edit },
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
  const { tokens } = PRICES[site];
  const cents = (text * tokens.text + input * tokens.input + output * tokens.output) / 1_000_000;
  return output >= OUTPUT_TOKENS_MIN && input > 0 ? Math.ceil(cents) : null;
}
