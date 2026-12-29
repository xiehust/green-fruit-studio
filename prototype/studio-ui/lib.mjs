// 各页共用的数据和小组件。
import { existsSync, readFileSync } from 'node:fs';
import { rnd } from './art.mjs';
const here = new URL('.', import.meta.url).pathname;
const cache = {};
export const I = (name, s = 16, cls = '', w = 1.8) => {
  cache[name] ??= readFileSync(`${here}node_modules/lucide-static/icons/${name}.svg`, 'utf8').replace(/<!--.*?-->/s, '').replace(/^[\s\S]*?<svg[\s\S]*?>/, '').replace(/<\/svg>\s*$/, '').replace(/\s+/g, ' ').trim();
  return `<svg class="${cls}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${cache[name]}</svg>`;
};
export const PLAY = (s = 14, c = 'currentColor') => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="${c}"><path d="M6 4.2c0-1.2 1.3-2 2.4-1.3l12 7.7c1 .6 1 2.1 0 2.7l-12 7.7C7.300 21.700 6 20.900 6 19.700z"/></svg>`;
export const img = (k, st = '') => { if (!existsSync(`${here}img/${k}.jpg`)) throw new Error(`没有图片 ${k}`); return `<img src="img/${k}.jpg" alt="" style="${st}">`; };
export const wave = (seed, count, h, st = '', gap) => { const r = rnd(seed); let e = 0.4; return `<div class="wave" style="height:${h}px;${gap ? `gap:${gap}px;` : ''}${st}">${Array.from({ length: count }, () => { e = Math.max(0.12, Math.min(1, e + (r() - 0.5) * 0.75)); return `<i style="height:${Math.max(2, Math.round(h * e))}px"></i>`; }).join('')}</div>`; };

export const WHO = { 阿栀: ['zhi-face', 'var(--pink)'], 陆沉: ['lu-face', 'var(--run)'] };
export const face = (who, s = 20, r = 50) => img(WHO[who][0], `width:${s}px;height:${s}px;border-radius:${r}%;object-position:50% 30%;flex:none`);

export const SHOTS = [
  { n: 1, sc: 1, size: '全景', sec: 4, cam: '固定', act: '雨夜的旧站台只亮着一盏灯，阿栀撑伞站在黄线后', lines: [], st: 'picked' },
  { n: 2, sc: 1, size: '近景', sec: 5, cam: '缓慢推近', act: '阿栀缓慢抬起伞沿，看着陆沉', lines: [['陆沉', '这么晚，还有车吗？'], ['阿栀', '末班车，还有七分钟。']], st: 'choose' },
  { n: 3, sc: 1, size: '中景', sec: 5, cam: '轻微手持', act: '陆沉淋着雨，手里攥着一张旧车票', lines: [['陆沉', '七年前，你也是这么说的。']], st: 'picked' },
  { n: 4, sc: 1, size: '特写', sec: 4, cam: '固定', act: '阿栀低下头，睫毛上挂着雨', lines: [['阿栀', '原来他都记得。', '心声']], st: 'stale' },
  { n: 5, sc: 1, size: '全景', sec: 5, cam: '固定', act: '列车进站，车灯从右边照亮两人', lines: [], st: 'running' },
  { n: 6, sc: 2, size: '中景', sec: 4, cam: '固定', act: '空荡的车厢，两人隔着过道坐下', lines: [], st: 'frame' },
  { n: 7, sc: 2, size: '近景', sec: 5, cam: '固定', act: '陆沉把旧车票放在窗台上', lines: [['陆沉', '票，我一直留着。']], st: 'frame' },
  { n: 8, sc: 2, size: '特写', sec: 3, cam: '固定', act: '车票上的日期，是七年前的今天', lines: [], st: 'frame' },
  { n: 9, sc: 2, size: '近景', sec: 5, cam: '缓慢横移', act: '阿栀望着窗外，玻璃映出她的脸', lines: [['阿栀', '那天我没有上车，是因为医院打来电话，说我妈妈等不到天亮了。']], st: 'voice' },
  { n: 10, sc: 2, size: '特写', sec: 4, cam: '固定', act: '手机亮起，来电显示“海城医院”', lines: [], st: 'empty' },
  { n: 11, sc: 3, size: '全景', sec: 4, cam: '缓慢拉远', act: '清晨的天台，白床单被风吹起', lines: [], st: 'empty' },
  { n: 12, sc: 3, size: '中景', sec: 5, cam: '固定', act: '阿栀把车票还给陆沉', lines: [['阿栀', '这一次，换我等你。']], st: 'empty' },
  { n: 13, sc: 3, size: '近景', sec: 4, cam: '固定', act: '陆沉愣住，然后笑了', lines: [], st: 'empty' },
  { n: 14, sc: 3, size: '全景', sec: 4, cam: '固定', act: '两人的背影，城市慢慢醒来', lines: [], st: 'empty' },
];
export const SCENES = [
  { n: 1, name: '旧站台', time: '雨夜', loc: 'loc-station', sec: 23 },
  { n: 2, name: '末班车厢', time: '夜', loc: 'loc-cabin', sec: 21 },
  { n: 3, name: '医院天台', time: '清晨', loc: 'loc-roof', sec: 17 },
];
export const ST = {
  picked: ['已选用', 'ok', 'circle-check'], choose: ['3 个候选，待选用', 'warn', 'columns-3'], stale: ['可能过期', 'warn', 'history'],
  running: ['生成中 64%', 'run', 'loader-circle'], frame: ['画面稿已好', '', 'image'], voice: ['还没配音', '', 'mic'], empty: ['没开始', '', 'circle-dashed'],
};

let lgN = 0;
export const LOGO = () => { const g = `lg${++lgN}`; return `<svg class="logo" viewBox="0 0 34 34"><defs><linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d3ff6e"/><stop offset="1" stop-color="#5fae1f"/></linearGradient></defs><path d="M17 10.500c-7.200-2.600-13.200 1.900-13.200 9.200 0 6.900 5.400 12 13.200 12s13.200-5.100 13.200-12c0-7.300-6-11.800-13.200-9.200z" fill="url(#${g})"/><path d="M17 10.800c-.4-4.200 2.300-8 8.700-8.600.5 5.400-3 8.600-8.700 8.600z" fill="#8fd63c"/><path d="M13.900 16.700v8.200c0 .8.900 1.300 1.600.9l6.700-4.100c.6-.4.6-1.300 0-1.700l-6.700-4.200c-.7-.4-1.600.1-1.600.9z" fill="#16210a"/></svg>`; };

export const rail = (on, jobs = 2) => `<div class="rail">${LOGO()}${[['works', 'layout-grid', '作品'], ['assets', 'library', '素材'], ['jobs', 'list-checks', '任务', jobs], ['models', 'boxes', '模型'], ['cost', 'wallet', '花费']].map(([k, i, t, b]) => `<div class="it ${k === on ? 'on' : ''}" ${{ works: 'data-go="home"', models: 'data-go="models"' }[k] || ''}>${I(i, 19)}<span>${t}</span>${b ? `<span class="bdg">${b}</span>` : ''}</div>`).join('')}<div style="flex:1"></div><div class="it">${I('settings', 19)}<span>设置</span></div><div class="ava" style="margin:8px 0 4px">C</div></div>`;

export const STEP_STATE = { canvas: 0 };
export function top(on, { work = '雨夜站台', ep = '第 1 集 · 重逢', spent = '30.2', hold = 5.8, script = 'ok', cast = 'ok', shots = '3 / 14', final = '', pri = `<div class="btn" style="opacity:.45">${I('download', 15)}导出</div>` } = {}) {
  const mark = (s) => (s === 'ok' ? I('circle-check', 14, 'ok', 2.2) : s === 'todo' ? I('circle-alert', 14, 'warn', 2.2) : s ? `<small>${s}</small>` : `<small style="opacity:.6">${I('lock', 12)}</small>`);
  const step = (k, i, t, s) => `<div class="st ${k === on ? 'on' : ''}" data-go="${k}">${I(i, 15)}${t}${s === undefined ? '' : mark(s)}</div>`;
  return `<div class="top"><div class="crumb"><span class="t2">${work}</span><span class="sep">/</span><span class="b row g4">${ep} ${I('chevron-down', 14, 't3')}</span></div>
  <div class="steps">${step('canvas', 'workflow', '画布')}<div class="bar"></div>${step('script', 'file-text', '剧本', script)}<span class="t3">${I('chevron-right', 13)}</span>${step('cast', 'users-round', '设定', cast)}<span class="t3">${I('chevron-right', 13)}</span>${step('shots', 'clapperboard', '分镜', shots)}<span class="t3">${I('chevron-right', 13)}</span>${step('final', 'film', '成片', final)}</div>
  <div class="right"><div class="money">${I('wallet', 14, 't3')}<span><b class="m">¥${spent}</b><span class="t3"> / 300</span></span><div class="meter"><i style="width:${Math.max(2, spent / 3)}%"></i><i class="h" style="width:${hold / 3}%"></i></div></div><div class="btn">${PLAY(12)}整集预演</div>${pri}</div></div>`;
}
export const app = (body, theme = '') => `<div class="app ${theme}">${body}</div>`;
export const flow = (a, b, c = 'var(--line2)', { w = 1.6, o = 1, dash = '', v = false } = {}) => { const [x1, y1] = a, [x2, y2] = b, k = v ? Math.max(24, Math.abs(y2 - y1) * 0.5) : Math.max(34, Math.abs(x2 - x1) * 0.5); return `<path d="M${x1},${y1} C${v ? `${x1},${y1 + k} ${x2},${y2 - k}` : `${x1 + k},${y1} ${x2 - k},${y2}`} ${x2},${y2}" fill="none" stroke="${c}" stroke-width="${w}" opacity="${o}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`; };
export const yuan = (x) => `¥${x.toFixed(1)}`;
