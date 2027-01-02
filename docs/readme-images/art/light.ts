import { tag, uniqueId } from '../../../apps/worker/art/svg.ts';

/** 夜景里的光：给人物打光、描边，水面的倒影和雾。都返回一段 SVG。 */

/** 只有轮廓的一份，用来把光限制在人物身上。 */
function silhouette(body: string): { defs: string; mask: string } {
  const [white, mask] = [uniqueId(), uniqueId()];
  const defs =
    tag(
      'filter',
      { id: white, x: '-50%', y: '-50%', width: '200%', height: '200%' },
      '<feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1 0"/>',
    ) + tag('mask', { id: mask }, tag('g', { filter: `url(#${white})` }, body));
  return { defs, mask: `url(#${mask})` };
}

export interface Lighting {
  /** 整个人先压成夜里的颜色，用正片叠底。 */
  tint: string;
  /** 叠在上面的光，超出人物的部分不画。 */
  glow?: string;
  /** 一侧的轮廓光。dx、dy 是光从哪边来，width 是多宽。 */
  rims?: { color: string; dx: number; dy: number; blur?: number; opacity?: number }[];
}

/** 把平着画好的人物放进夜里：压暗，打光，描一圈边。 */
export function lit(body: string, { tint, glow = '', rims = [] }: Lighting): string {
  const { defs, mask } = silhouette(body);
  const edges = rims.map(({ color, dx, dy, blur = 2, opacity = 1 }) => {
    const id = uniqueId();
    return (
      tag(
        'filter',
        { id, x: '-20%', y: '-20%', width: '140%', height: '140%' },
        [
          `<feGaussianBlur in="SourceAlpha" stdDeviation="${blur}" result="soft"/>`,
          `<feOffset in="soft" dx="${-dx}" dy="${-dy}" result="moved"/>`,
          `<feFlood flood-color="${color}" flood-opacity="${opacity}"/>`,
          '<feComposite in2="SourceAlpha" operator="in"/>',
          '<feComposite in2="moved" operator="out"/>',
        ].join(''),
      ) + tag('g', { filter: `url(#${id})`, style: 'mix-blend-mode:screen' }, body)
    );
  });
  return (
    defs +
    tag(
      'g',
      { mask, style: 'isolation:isolate' },
      [
        body,
        `<rect x="-4000" y="-4000" width="8000" height="8000" fill="${tint}" style="mix-blend-mode:multiply"/>`,
        glow,
        ...edges,
      ].join(''),
    )
  );
}

/** 水面：把水平线以上的内容倒过来，被波纹打散，再压暗。 */
export function reflection(
  content: string,
  horizon: number,
  { strength = 34, dark = 0.45, seed = 3 } = {},
): string {
  const [id, ripple, above] = [uniqueId(), uniqueId(), uniqueId()];
  return [
    tag('clipPath', { id: above }, `<rect x="0" y="0" width="1920" height="${horizon + 2}"/>`),
    tag('g', { id, 'clip-path': `url(#${above})` }, content),
    tag(
      'filter',
      { id: ripple, x: '0', y: '0', width: '100%', height: '100%' },
      [
        '<feGaussianBlur stdDeviation="3 20" result="soft"/>',
        `<feTurbulence type="fractalNoise" baseFrequency="0.006 0.11" numOctaves="3" seed="${seed}"/>`,
        `<feDisplacementMap in="soft" scale="${strength}" xChannelSelector="R" yChannelSelector="G"/>`,
      ].join(''),
    ),
    tag(
      'g',
      { filter: `url(#${ripple})` },
      `<use href="#${id}" transform="translate(0,${horizon * 2}) scale(1,-1)"/>`,
    ),
    `<rect x="0" y="${horizon}" width="1920" height="1080" fill="#060b24" opacity="${dark}"/>`,
  ].join('');
}

/** 一团光，叠加在画面上。 */
export function halo(x: number, y: number, r: number, color: string, opacity = 1): string {
  const id = uniqueId();
  return (
    `<radialGradient id="${id}"><stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/>` +
    `<stop offset="0.35" stop-color="${color}" stop-opacity="${opacity * 0.38}"/>` +
    `<stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>` +
    `<circle cx="${x}" cy="${y}" r="${r}" fill="url(#${id})" style="mix-blend-mode:screen"/>`
  );
}

/** 一层薄雾。 */
export function mist(y: number, height: number, color: string, opacity: number, seed = 1): string {
  const [id, fade] = [uniqueId(), uniqueId()];
  return (
    `<filter id="${id}" x="0" y="0" width="100%" height="100%">` +
    `<feTurbulence type="fractalNoise" baseFrequency="0.0022 0.011" numOctaves="4" seed="${seed}"/>` +
    '<feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  2.6 0 0 0 -0.85" result="cloud"/>' +
    `<feFlood flood-color="${color}"/><feComposite in2="cloud" operator="in"/>` +
    '<feComposite in2="SourceAlpha" operator="in"/></filter>' +
    `<linearGradient id="${fade}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/>` +
    '<stop offset="0.5" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>' +
    `<g opacity="${opacity}"><rect x="0" y="${y}" width="1920" height="${height}" fill="url(#${fade})" filter="url(#${id})"/></g>`
  );
}
