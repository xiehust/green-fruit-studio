// 设计图用的插画：全部由程序画出，不含第三方图片。仅供原型，不进产品。
export const rnd = (seed) => { let s = (seed * 7919 + 13) >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; };
const f = (n) => Math.round(n * 10) / 10;
let n = 0; const uid = (p) => `${p}${++n}`;
const P = (pts) => pts.map((p) => p.map(f).join(',')).join(' ');
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];

const lin = (id, stops, x1 = 0, y1 = 0, x2 = 0, y2 = 1) => `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</linearGradient>`;
const rad = (id, stops, cx = 0.5, cy = 0.5, r = 0.5) => `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</radialGradient>`;
const blurF = (id, s) => `<filter id="${id}" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${s}"/></filter>`;

function doc(w, h, body, { grade = '', vignette = 0.55, grain = 0.10 } = {}) {
  const v = uid('v'), g = uid('g');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"><defs>${[2, 4, 8, 14, 26, 50].map((s) => blurF(`b${s}`, s)).join('')}${rad(v, [[0.45, '#000', 0], [1, '#02040c', vignette]], 0.5, 0.46, 0.78)}<filter id="${g}"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0.9 0 0 0 -0.12"/></filter></defs>${body}${grade}<rect width="${w}" height="${h}" fill="url(#${v})"/><rect width="${w}" height="${h}" filter="url(#${g})" opacity="${grain}" style="mix-blend-mode:overlay"/></svg>`;
}

function rain(w, h, seed, count = 170, slant = 0.13, a = 0.34) {
  const r = rnd(seed); let s = '';
  for (let i = 0; i < count; i++) {
    const x = r() * w * 1.2 - w * 0.05, y = r() * h * 1.1 - h * 0.1, l = 16 + r() * 62;
    s += `<line x1="${f(x)}" y1="${f(y)}" x2="${f(x - l * slant)}" y2="${f(y + l)}" stroke="#d6e6ff" stroke-width="${f(0.5 + r() * 1.3)}" opacity="${f(0.06 + r() * a)}"/>`;
  }
  return `<g stroke-linecap="round">${s}</g>`;
}
function bokeh(x, y, w, h, seed, count = 26, cols = ['#ffcf7a', '#8fc2ff', '#ff9f6b', '#fff1c9', '#7fe0d0'], size = 1) {
  const r = rnd(seed); let s = '';
  for (let i = 0; i < count; i++) { const R = (5 + r() * 20) * size; s += `<circle cx="${f(x + r() * w)}" cy="${f(y + r() * h)}" r="${f(R)}" fill="${cols[Math.floor(r() * cols.length)]}" opacity="${f(0.12 + r() * 0.42)}"/>`; }
  return `<g filter="url(#b2)" style="mix-blend-mode:screen">${s}</g>`;
}
function city(x0, x1, base, seed, { lo = 40, hi = 170, fill = '#101c38', lit = '#ffd58a', density = 0.32, win = true } = {}) {
  const r = rnd(seed); let s = '', x = x0;
  while (x < x1) {
    const bw = 22 + r() * 42, bh = lo + r() * (hi - lo);
    s += `<rect x="${f(x)}" y="${f(base - bh)}" width="${f(bw)}" height="${f(bh + 4)}" fill="${fill}"/>`;
    if (win) for (let yy = base - bh + 8; yy < base - 8; yy += 10) for (let xx = x + 5; xx < x + bw - 6; xx += 8) if (r() < density) s += `<rect x="${f(xx)}" y="${f(yy)}" width="3.4" height="4.6" fill="${r() < 0.8 ? lit : '#a9cbff'}" opacity="${f(0.35 + r() * 0.6)}"/>`;
    x += bw + r() * 5;
  }
  return s;
}

/* ---------- 地点一：旧站台，雨夜 ---------- */
export function stationBG(w, h, { seed = 1, train = 0, soft = 0, lampX = 0.3 } = {}) {
  const V = [w * 0.68, h * 0.5], tall = h > w, sky = uid('s'), pl = uid('p'), roof = uid('r'), glow = uid('g'), tr = uid('t'), cone = uid('c'), rail = uid('l');
  const near = (x, y) => [x * w, y * h];
  const r = rnd(seed + 40);
  let d = `<defs>${lin(sky, [[0, '#060b1c'], [0.42, '#132648'], [0.56, '#35568a'], [1, '#0b1428']])}${lin(pl, [[0, '#3a4d70'], [0.35, '#26354f'], [1, '#141d30']])}${lin(roof, [[0, '#0a101f'], [1, '#1c2740']])}${rad(glow, [[0, '#fff0c4', 0.95], [0.18, '#ffd480', 0.62], [0.5, '#ffb04d', 0.2], [1, '#ff9a3c', 0]])}${lin(cone, [[0, '#ffe2a0', 0.42], [1, '#ffd27a', 0]])}${rad(tr, [[0, '#fff', 1], [0.2, '#eaf3ff', 0.85], [0.55, '#a9cdff', 0.28], [1, '#8bb8ff', 0]])}${lin(rail, [[0, '#8fb0dd', 0.1], [1, '#a9c4ea', 0.75]])}</defs>`;
  let s = `<rect width="${w}" height="${h}" fill="url(#${sky})"/>`;
  s += `<ellipse cx="${w * 0.8}" cy="${h * 0.5}" rx="${w * 0.6}" ry="${h * 0.1}" fill="#5b84c4" opacity=".35" filter="url(#b26)"/>`;
  s += `<g filter="url(#b2)">${city(w * 0.42, w * 1.05, V[1] + 6, seed + 3, { lo: h * 0.03, hi: h * 0.17 })}</g>`;
  // 轨道
  s += `<polygon points="${P([V, near(0.86, 1), near(1.6, 1), near(1.6, 0.52)])}" fill="#0c1526"/>`;
  for (const x of [1.0, 1.22]) s += `<polygon points="${P([V, near(x, 1), near(x + 0.018, 1)])}" fill="url(#${rail})"/>`;
  // 站台面
  s += `<polygon points="${P([V, near(0.86, 1), near(-0.4, 1), near(-0.4, 0.62)])}" fill="url(#${pl})"/>`;
  s += `<polygon points="${P([V, near(0.86, 1), near(0.93, 1)])}" fill="#070d1a"/>`;
  s += `<polygon points="${P([V, near(0.66, 1), near(0.76, 1)])}" fill="#e0ad3a" opacity=".82"/>`;
  s += `<polygon points="${P([V, near(0.835, 1), near(0.86, 1)])}" fill="#dfe8f6" opacity=".55"/>`;
  for (let i = 1; i < 9; i++) { const t = 1 - 1 / (1 + i * 0.42), a = mix(near(-0.4, 1), V, t), b = mix(near(0.86, 1), V, t); s += `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke="#0b1324" stroke-width="${f(2.2 * (1 - t) + 0.3)}" opacity=".5"/>`; }
  // 雨棚
  s += `<polygon points="${P([V, near(0.98, -0.02), near(-0.4, -0.02), near(-0.4, 0.33)])}" fill="url(#${roof})"/>`;
  for (let i = 0; i < 7; i++) { const t = 1 - 1 / (1 + i * 0.5), a = mix(near(-0.4, 0.33), V, t), b = mix(near(0.98, -0.02), V, t); s += `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke="#33456b" stroke-width="${f(8 * (1 - t) + 1)}" opacity=".65"/>`; }
  s += `<line x1="${V[0]}" y1="${V[1]}" x2="${w * 0.98}" y2="${-h * 0.02}" stroke="#5a77ab" stroke-width="3" opacity=".7"/>`;
  // 后墙和自动售货机
  s += `<polygon points="${P([near(-0.4, 0.33), V, near(-0.4, 0.62)])}" fill="#17233c"/>`;
  const vm = mix(near(-0.1, 0.6), V, 0.36), vh = h * (tall ? 0.115 : 0.2), vw = vh * 0.52;
  s += `<g><rect x="${f(vm[0] - vw)}" y="${f(vm[1] - vh)}" width="${f(vw)}" height="${f(vh * 1.06)}" rx="3" fill="#b9414a"/><rect x="${f(vm[0] - vw * 0.92)}" y="${f(vm[1] - vh * 0.95)}" width="${f(vw * 0.84)}" height="${f(vh * 0.56)}" fill="#eaf6ff"/>`;
  for (let a = 0; a < 3; a++) for (let b = 0; b < 5; b++) s += `<rect x="${f(vm[0] - vw * 0.86 + b * vw * 0.15)}" y="${f(vm[1] - vh * 0.9 + a * vh * 0.17)}" width="${f(vw * 0.09)}" height="${f(vh * 0.12)}" fill="${['#e2574c', '#3f8ae0', '#48b27a', '#f0b43c', '#7a5bd0'][(a * 2 + b) % 5]}"/>`;
  s += `<ellipse cx="${f(vm[0] - vw / 2)}" cy="${f(vm[1] - vh * 0.6)}" rx="${f(vw * 1.7)}" ry="${f(vh * 0.95)}" fill="#bfe3ff" opacity=".22" filter="url(#b14)" style="mix-blend-mode:screen"/><rect x="${f(vm[0] - vw)}" y="${f(vm[1] + vh * 0.1)}" width="${f(vw * 0.9)}" height="${f(vh * 1.1)}" fill="#bfe0ff" opacity=".25" filter="url(#b8)" style="mix-blend-mode:screen"/></g>`;
  // 柱子
  for (const t of [0.7, 0.5, 0.2]) { const b = mix(near(0.16, 0.95), V, t), a = mix(near(0.16, 0.06), V, t), pw = w * 0.062 * (1 - t); s += `<rect x="${f(b[0] - pw / 2)}" y="${f(a[1])}" width="${f(pw)}" height="${f(b[1] - a[1])}" fill="#22314f"/><rect x="${f(b[0] + pw * 0.18)}" y="${f(a[1])}" width="${f(pw * 0.32)}" height="${f(b[1] - a[1])}" fill="#f2c477" opacity="${t < 0.6 ? 0.34 : 0.16}"/>`; }
  // 站名牌
  const sx = w * (tall ? 0.36 : 0.47), sy = h * (tall ? 0.262 : 0.235), sw = w * (tall ? 0.2 : 0.12);
  s += `<g><line x1="${sx + sw * 0.18}" y1="${sy - h * 0.07}" x2="${sx + sw * 0.18}" y2="${sy}" stroke="#5a77ab" stroke-width="2"/><line x1="${sx + sw * 0.82}" y1="${sy - h * 0.08}" x2="${sx + sw * 0.82}" y2="${sy}" stroke="#5a77ab" stroke-width="2"/><rect x="${sx}" y="${sy}" width="${sw}" height="${sw * 0.36}" rx="2" fill="#f3f7ff"/><rect x="${sx}" y="${sy + sw * 0.25}" width="${sw}" height="${sw * 0.05}" fill="#2f6fd6"/><text x="${sx + sw / 2}" y="${sy + sw * 0.21}" font-size="${sw * 0.18}" font-weight="700" text-anchor="middle" fill="#1b2a47" font-family="Noto Sans SC Variable,sans-serif">栀 子 站</text></g>`;
  // 灯
  const L = [w * lampX, h * (tall ? 0.2 : 0.16)];
  s += `<line x1="${L[0]}" y1="${L[1] - h * 0.09}" x2="${L[0]}" y2="${L[1]}" stroke="#46608f" stroke-width="3"/><polygon points="${P([[L[0] - 16, L[1] + 8], [L[0] + 16, L[1] + 8], [L[0] + 8, L[1] - 6], [L[0] - 8, L[1] - 6]])}" fill="#2a3a5c"/>`;
  s += `<polygon points="${P([[L[0] - 14, L[1] + 8], [L[0] + 14, L[1] + 8], [L[0] + w * 0.36, h * 0.92], [L[0] - w * 0.34, h * 0.92]])}" fill="url(#${cone})" filter="url(#b14)" style="mix-blend-mode:screen"/>`;
  s += `<circle cx="${L[0]}" cy="${L[1] + 10}" r="${Math.min(w, h) * 0.42}" fill="url(#${glow})" style="mix-blend-mode:screen"/><ellipse cx="${L[0]}" cy="${L[1] + 10}" rx="13" ry="6" fill="#fffbe8"/>`;
  s += `<ellipse cx="${L[0] + w * 0.03}" cy="${h * 0.86}" rx="${w * 0.3}" ry="${h * 0.05}" fill="#ffcd7a" opacity=".34" filter="url(#b14)" style="mix-blend-mode:screen"/><rect x="${L[0] - 8}" y="${h * 0.76}" width="22" height="${h * 0.24}" fill="#ffe0a0" opacity=".32" filter="url(#b8)" style="mix-blend-mode:screen"/>`;
  // 积水反光
  for (let i = 0; i < 16; i++) { const t = r(), y = lerp(h * 0.7, h * 0.99, t), x = r() * w * 0.66; s += `<ellipse cx="${f(x)}" cy="${f(y)}" rx="${f((14 + r() * 46) * (0.5 + t))}" ry="${f(1.4 + t * 3)}" fill="${r() < 0.6 ? '#ffd996' : '#9cc3ff'}" opacity="${f(0.1 + r() * 0.25)}" style="mix-blend-mode:screen"/>`; }
  if (train) {
    const A = near(tall ? 0.64 : 0.66, tall ? 0.335 : 0.24), B = near(tall ? 1.03 : 0.95, tall ? 0.7 : 0.86), fw = B[0] - A[0], fh = B[1] - A[1];
    s += `<polygon points="${P([[A[0], A[1] + 8], V, [V[0], V[1] + 14], [A[0], B[1] - 10]])}" fill="#8d9db8"/>`;
    s += `<rect x="${f(A[0])}" y="${f(A[1])}" width="${f(fw)}" height="${f(fh)}" rx="${f(fw * 0.13)}" fill="#cfd9e8"/><rect x="${f(A[0])}" y="${f(A[1] + fh * 0.6)}" width="${f(fw)}" height="${f(fh * 0.16)}" fill="#2f7d6b"/><rect x="${f(A[0] + fw * 0.09)}" y="${f(A[1] + fh * 0.17)}" width="${f(fw * 0.82)}" height="${f(fh * 0.36)}" rx="${f(fw * 0.06)}" fill="#16233d"/><polygon points="${P([[A[0] + fw * 0.2, A[1] + fh * 0.17], [A[0] + fw * 0.42, A[1] + fh * 0.17], [A[0] + fw * 0.24, A[1] + fh * 0.53], [A[0] + fw * 0.1, A[1] + fh * 0.53]])}" fill="#7fa3d6" opacity=".35"/>`;
    s += `<rect x="${f(A[0] + fw * 0.28)}" y="${f(A[1] + fh * 0.05)}" width="${f(fw * 0.44)}" height="${f(fh * 0.085)}" rx="3" fill="#10131c"/><text x="${f(A[0] + fw * 0.5)}" y="${f(A[1] + fh * 0.118)}" font-size="${f(fh * 0.068)}" text-anchor="middle" fill="#ffae42" font-weight="700" font-family="Noto Sans SC Variable,sans-serif">末班</text>`;
    for (const q of [0.2, 0.8]) s += `<circle cx="${f(A[0] + fw * q)}" cy="${f(A[1] + fh * 0.84)}" r="${f(Math.min(w, h) * 0.34)}" fill="url(#${tr})" style="mix-blend-mode:screen"/><circle cx="${f(A[0] + fw * q)}" cy="${f(A[1] + fh * 0.84)}" r="${f(fw * 0.06)}" fill="#fff"/>`;
    s += `<polygon points="${P([[A[0] + fw * 0.2, A[1] + fh * 0.78], [A[0] + fw * 0.2, A[1] + fh * 0.92], [-w * 0.1, h * 1.02], [-w * 0.1, h * 0.52]])}" fill="#cfe4ff" opacity=".2" filter="url(#b14)" style="mix-blend-mode:screen"/>`;
  }
  return d + (soft ? `<g filter="url(#b${soft})">${s}</g>` : s);
}

/* ---------- 地点二：末班车厢 ---------- */
export function carriageBG(w, h, { seed = 5, soft = 0 } = {}) {
  const V = [w * 0.5, h * 0.46], N = (x, y) => [x * w, y * h], g1 = uid('a'), g2 = uid('b'), g3 = uid('c'), gl = uid('d');
  let d = `<defs>${lin(g1, [[0, '#2b3d4f'], [1, '#54708a']])}${lin(g2, [[0, '#6d7f86'], [1, '#2a3640']])}${lin(g3, [[0, '#dce9ec'], [1, '#a9bdc4']])}${lin(gl, [[0, '#0d1b38'], [1, '#2a4a7d']])}</defs>`, s = '';
  s += `<rect width="${w}" height="${h}" fill="#93a9b2"/>`;
  s += `<polygon points="${P([N(-0.1, -0.02), N(1.1, -0.02), V])}" fill="url(#${g3})"/>`;
  s += `<polygon points="${P([N(-0.1, 1.02), N(1.1, 1.02), V])}" fill="url(#${g2})"/>`;
  for (const m of [0, 1]) {
    const X = (x) => (m ? 1 - x : x), Q = (x, y) => N(X(x), y);
    s += `<polygon points="${P([Q(-0.1, -0.02), V, Q(-0.1, 1.02)])}" fill="url(#${g1})"/>`;
    const top = [Q(-0.1, 0.2), V], bot = [Q(-0.1, 0.62), V];
    for (const [a, b] of [[0.02, 0.34], [0.38, 0.56], [0.59, 0.7], [0.72, 0.79]]) {
      const p = [mix(...top, a), mix(...top, b), mix(...bot, b), mix(...bot, a)];
      s += `<polygon points="${P(p)}" fill="url(#${gl})" stroke="#c9d8de" stroke-width="${f(6 * (1 - a))}"/>`;
      const r = rnd(seed + a * 100 + m * 9);
      for (let i = 0; i < 9; i++) { const t = lerp(a, b, r()), q = mix(mix(...top, t), mix(...bot, t), 0.45 + r() * 0.5); s += `<circle cx="${f(q[0])}" cy="${f(q[1])}" r="${f((3 + r() * 9) * (1 - a))}" fill="${['#ffcf7a', '#9cc8ff', '#ff9f6b'][Math.floor(r() * 3)]}" opacity=".7" filter="url(#b2)"/>`; }
    }
    const st = [Q(-0.1, 0.72), V], sb = [Q(-0.1, 0.98), V], sf = [Q(0.2, 1.02), V];
    s += `<polygon points="${P([mix(...st, 0), mix(...st, 0.78), mix(...sb, 0.78), mix(...sb, 0)])}" fill="#2f7d6b"/><polygon points="${P([mix(...sb, 0), mix(...sb, 0.78), mix(...sf, 0.78), mix(...sf, 0)])}" fill="#46a08a"/>`;
    for (const t of [0.1, 0.32, 0.5, 0.63, 0.72]) { const a = mix(N(X(0.26), -0.02), V, t), k = 1 - t; s += `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(a[0])}" y2="${f(a[1] + h * 0.1 * k)}" stroke="#e7eef0" stroke-width="${f(5 * k)}"/><ellipse cx="${f(a[0])}" cy="${f(a[1] + h * 0.125 * k)}" rx="${f(w * 0.038 * k)}" ry="${f(h * 0.027 * k)}" fill="none" stroke="#fff" stroke-width="${f(7 * k)}"/>`; }
    const lt = [N(X(0.36), -0.02), V], lu = [N(X(0.45), -0.02), V];
    s += `<polygon points="${P([mix(...lt, 0), mix(...lt, 0.82), mix(...lu, 0.82), mix(...lu, 0)])}" fill="#fff" filter="url(#b2)"/><polygon points="${P([mix(...lt, 0), mix(...lt, 0.82), mix(...lu, 0.82), mix(...lu, 0)])}" fill="#eafcff" opacity=".7" filter="url(#b14)" style="mix-blend-mode:screen"/>`;
  }
  const dw = w * 0.13, dh = dw * 1.7; s += `<rect x="${V[0] - dw / 2}" y="${V[1] - dh * 0.46}" width="${dw}" height="${dh}" fill="#5b7280"/><rect x="${V[0] - dw * 0.3}" y="${V[1] - dh * 0.34}" width="${dw * 0.6}" height="${dh * 0.4}" fill="#152747"/>`;
  s += `<rect width="${w}" height="${h}" fill="#12305a" opacity=".3" style="mix-blend-mode:multiply"/>`;
  return d + (soft ? `<g filter="url(#b${soft})">${s}</g>` : s);
}
export function windowBG(w, h, { seed = 8, soft = 0 } = {}) {
  const g = uid('w'), r = rnd(seed), x0 = w * 0.08, y0 = h * 0.07, ww = w * 0.98, hh = h * 0.6; let drops = '';
  for (let i = 0; i < 90; i++) { const x = x0 + r() * ww, y = y0 + r() * hh, R = 1 + r() * 3.4; drops += `<ellipse cx="${f(x)}" cy="${f(y)}" rx="${f(R)}" ry="${f(R * 1.3)}" fill="#dcecff" opacity="${f(0.2 + r() * 0.5)}"/>`; if (r() < 0.2) drops += `<line x1="${f(x)}" y1="${f(y)}" x2="${f(x - 3)}" y2="${f(y - 20 - r() * 50)}" stroke="#dcecff" stroke-width="1.4" opacity=".25"/>`; }
  const s = `<rect width="${w}" height="${h}" fill="#3b5564"/><rect x="${x0}" y="${y0}" width="${ww}" height="${hh}" rx="20" fill="url(#${g})"/>${bokeh(x0, y0 + hh * 0.45, ww, hh * 0.5, seed, 38, undefined, 1.2)}<g filter="url(#b4)">${city(x0, w, y0 + hh * 0.98, seed, { lo: 40, hi: 190, fill: '#0c1833' })}</g>${drops}<rect x="${x0}" y="${y0}" width="${ww}" height="${hh}" rx="20" fill="none" stroke="#c7d6dc" stroke-width="10"/><rect x="0" y="${y0 + hh + 8}" width="${w}" height="16" fill="#dbe6ea"/><rect x="0" y="${y0 + hh + 24}" width="${w}" height="${h}" fill="#2c414e"/><rect x="0" y="${h * 0.84}" width="${w}" height="${h * 0.2}" fill="#2f7d6b"/>`;
  return `<defs>${lin(g, [[0, '#081226'], [0.6, '#17305c'], [1, '#345a93']])}</defs>` + (soft ? `<g filter="url(#b${soft})">${s}</g>` : s);
}

/* ---------- 地点三：医院天台，清晨 ---------- */
export function roofBG(w, h, { seed = 11, soft = 0, sheets = true } = {}) {
  const g = uid('k'), sg = uid('u'), sh = uid('h'), fl = uid('f'), r = rnd(seed), H = h * 0.6;
  let s = `<rect width="${w}" height="${h}" fill="url(#${g})"/>`;
  for (let i = 0; i < 9; i++) s += `<ellipse cx="${f(r() * w)}" cy="${f(h * 0.1 + r() * h * 0.32)}" rx="${f(60 + r() * 150)}" ry="${f(6 + r() * 15)}" fill="#fff1e2" opacity="${f(0.25 + r() * 0.4)}" filter="url(#b8)"/>`;
  s += `<circle cx="${w * 0.66}" cy="${H - h * 0.04}" r="${Math.max(w, h) * 0.42}" fill="url(#${sg})" style="mix-blend-mode:screen"/><circle cx="${w * 0.66}" cy="${H - h * 0.045}" r="${Math.min(w, h) * 0.055}" fill="#fffbe9"/>`;
  s += `<g opacity=".55">${city(-10, w, H, seed + 1, { lo: h * 0.05, hi: h * 0.17, fill: '#b98a98', win: false })}</g>${city(-10, w, H + h * 0.02, seed + 2, { lo: h * 0.02, hi: h * 0.1, fill: '#7d6684', lit: '#ffe9b8', density: 0.12 })}`;
  s += `<rect x="0" y="${H + h * 0.015}" width="${w}" height="${h}" fill="url(#${fl})"/>`;
  const ry = H - h * 0.055; s += `<g stroke="#5c5470" stroke-width="4"><line x1="0" y1="${ry}" x2="${w}" y2="${ry}"/><line x1="0" y1="${ry + h * 0.035}" x2="${w}" y2="${ry + h * 0.035}" stroke-width="2.4"/>${Array.from({ length: Math.ceil(w / 46) + 1 }, (_, i) => `<line x1="${i * 46}" y1="${ry}" x2="${i * 46}" y2="${H + h * 0.03}" stroke-width="2.6"/>`).join('')}</g>`;
  if (sheets) {
    const y = h * 0.29; s += `<line x1="0" y1="${y + 4}" x2="${w}" y2="${y - h * 0.03}" stroke="#6d6480" stroke-width="2.4"/>`;
    for (const [x, sw, k] of w > h ? [[0.03, 0.17, 1], [0.8, 0.18, -1]] : [[-0.1, 0.36, 1], [0.74, 0.36, -1]]) {
      const X = x * w, W = sw * w, B = h * 0.33, c = k * W * 0.2;
      s += `<path d="M${f(X)},${y} L${f(X + W)},${y - 4} C${f(X + W + c)},${f(y + B * 0.35)} ${f(X + W + c * 0.2)},${f(y + B * 0.7)} ${f(X + W + c * 1.4)},${f(y + B)} C${f(X + W * 0.7 + c)},${f(y + B * 1.08)} ${f(X + W * 0.4 + c)},${f(y + B * 0.92)} ${f(X + c * 1.2)},${f(y + B)} C${f(X + c * 0.3)},${f(y + B * 0.6)} ${f(X + c)},${f(y + B * 0.3)} ${f(X)},${y} Z" fill="url(#${sh})"/>`;
      for (const q of [0.22, 0.47, 0.7]) s += `<path d="M${f(X + W * q)},${y + 4} C${f(X + W * q + c)},${f(y + B * 0.4)} ${f(X + W * q + c * 0.3)},${f(y + B * 0.7)} ${f(X + W * q + c * 1.2)},${f(y + B * 0.97)}" stroke="#c9b6c4" stroke-width="7" fill="none" opacity=".45" filter="url(#b2)"/>`;
    }
  }
  return `<defs>${lin(g, [[0, '#7fa9d6'], [0.3, '#f0bfae'], [0.52, '#ffd9a6'], [1, '#ffe7c2']])}${rad(sg, [[0, '#fff6d6', 1], [0.25, '#ffdf9e', 0.6], [1, '#ffb878', 0]])}${lin(sh, [[0, '#fff'], [1, '#f3dfe0']])}${lin(fl, [[0, '#b69aa6'], [1, '#75637c']])}</defs>` + (soft ? `<g filter="url(#b${soft})">${s}</g>` : s);
}

/* ---------- 角色 ---------- */
const LIGHT = {
  night: { skin: '#f1cdb9', shade: '#a9768a', rim: '#ffd591', amb: '#2a4376', ambA: 0.34 },
  cabin: { skin: '#f6d8c8', shade: '#b18695', rim: '#e4f6ff', amb: '#3a6a86', ambA: 0.2 },
  dawn: { skin: '#fbdcc6', shade: '#c78f8c', rim: '#fff0c8', amb: '#ffb27a', ambA: 0.14 },
  studio: { skin: '#fbe0d0', shade: '#d3a296', rim: '#ffffff', amb: '#ffffff', ambA: 0 },
};
const flower = (x, y, s = 1) => `<g transform="translate(${x},${y}) scale(${s})">${[0, 60, 120, 180, 240, 300].map((a) => `<ellipse cx="0" cy="-9.5" rx="6.6" ry="9.6" fill="#fffdf6" stroke="#cdbfae" stroke-width="1" transform="rotate(${a})"/>`).join('')}<circle r="4.6" fill="#f3c74e"/></g>`;

/** 阿栀：黑色长发，左侧白色栀子花发卡，米色大衣。 */
export function zhi({ light = 'night', eyes = 'open', pin = true, coat = '#d9c3a0', mouth = 'flat', hair = ['#1c1f33', '#31375a'], umbrella = false, tilt = 0, uniform = false, look = 0 } = {}) {
  const L = LIGHT[light], c = uid('z'), hg = uid('h'), ir = uid('i'), cg = uid('g'), dk = '#2a1f33';
  const face = 'M-76,-20 C-78,28 -68,58 -42,80 C-24,95 -9,104 0,104 C9,104 24,95 42,80 C68,58 78,28 76,-20 C76,-90 40,-122 0,-122 C-40,-122 -76,-90 -76,-20Z';
  const eye = (m) => {
    const t = `translate(${look * 3},0) scale(${m},1)`;
    if (eyes === 'closed') return `<g transform="scale(${m},1)"><path d="M-59,19 C-49,33 -27,34 -14,21" fill="none" stroke="${dk}" stroke-width="5" stroke-linecap="round"/><path d="M-56,24 l-7,5 M-47,29 l-5,7 M-37,31 l-2,7" stroke="${dk}" stroke-width="2.6" stroke-linecap="round"/><path d="M-56,3 C-46,-4 -28,-3 -17,5" fill="none" stroke="${L.shade}" stroke-width="2"/></g>`;
    const e = uid('e'); return `<g transform="${t}"><clipPath id="${e}"><path d="M-59,15 C-50,-3 -24,-5 -13,13 C-15,31 -26,39 -38,39 C-49,38 -57,30 -59,15Z"/></clipPath><g clip-path="url(#${e})"><rect x="-64" y="-8" width="56" height="52" fill="#fffaf6"/><rect x="-64" y="-8" width="56" height="16" fill="${L.shade}" opacity=".4"/><ellipse cx="-36" cy="19" rx="15" ry="19" fill="url(#${ir})"/><ellipse cx="-36" cy="17" rx="7" ry="10" fill="#1c1018"/><circle cx="-42" cy="9" r="5.4" fill="#fff"/><circle cx="-29" cy="28" r="2.8" fill="#ffe9cf" opacity=".9"/></g><path d="M-63,18 C-54,-7 -24,-11 -10,13 C-24,-1 -48,1 -57,16 L-66,14Z" fill="${dk}"/><path d="M-52,36 C-44,41 -32,41 -24,37" fill="none" stroke="${dk}" stroke-width="1.6" opacity=".6"/><path d="M-57,-4 C-46,-14 -28,-14 -16,-5" fill="none" stroke="${L.shade}" stroke-width="2"/></g>`;
  };
  const brow = (m) => `<path transform="scale(${m},1)" d="M-60,${eyes === 'closed' ? -16 : -20} C-48,-30 -30,-30 -17,${eyes === 'closed' ? -26 : -22}" fill="none" stroke="${hair[0]}" stroke-width="4.4" stroke-linecap="round" opacity=".85"/>`;
  const mth = { flat: `<path d="M-10,75 C-3,78 4,78 10,75" stroke="#8d3f4b" stroke-width="3" fill="none" stroke-linecap="round"/>`, open: `<path d="M-10,72 C-4,70 4,70 10,72 C8,83 -8,83 -10,72Z" fill="#8a3442"/><path d="M-6,80 C-2,77 3,77 6,80" fill="#e08a8a"/>`, smile: `<path d="M-14,71 C-6,81 6,81 14,71" stroke="#8d3f4b" stroke-width="3" fill="none" stroke-linecap="round"/>`, sad: `<path d="M-9,78 C-3,74 3,74 9,78" stroke="#8d3f4b" stroke-width="3" fill="none" stroke-linecap="round"/>` }[mouth];
  const umb = umbrella ? `<g><path d="M-262,-52 C-250,-236 -104,-318 0,-318 C104,-318 250,-236 262,-52 C232,-76 196,-76 174,-52 C140,-80 98,-80 66,-54 C34,-80 -34,-80 -66,-54 C-98,-80 -140,-80 -174,-52 C-196,-76 -232,-76 -262,-52Z" fill="#dcecff" opacity=".17"/><path d="M-262,-52 C-250,-236 -104,-318 0,-318 C104,-318 250,-236 262,-52" fill="none" stroke="#eef6ff" stroke-width="3.4" opacity=".75"/>${[-174, -66, 66, 174].map((x) => `<path d="M0,-318 C${x * 0.7},-280 ${x * 1.02},-170 ${x},-52" fill="none" stroke="#eef6ff" stroke-width="2" opacity=".5"/>`).join('')}<path d="M-262,-52 C-232,-76 -196,-76 -174,-52 C-140,-80 -98,-80 -66,-54 C-34,-80 34,-80 66,-54 C98,-80 140,-80 174,-52 C196,-76 232,-76 262,-52" fill="none" stroke="#eef6ff" stroke-width="2.6" opacity=".7"/><path d="M-196,-150 C-170,-220 -120,-262 -70,-282" stroke="#ffe3ae" stroke-width="9" fill="none" opacity=".55" stroke-linecap="round" filter="url(#b2)"/>${Array.from({ length: 34 }, (_, i) => { const r = rnd(i + 3); const a = Math.PI * (1.08 + r() * 0.84), q = 0.5 + r() * 0.48; return `<circle cx="${f(Math.cos(a) * 250 * q)}" cy="${f(-60 + Math.sin(a) * 250 * q)}" r="${f(1.6 + r() * 3)}" fill="#fff" opacity="${f(0.3 + r() * 0.5)}"/>`; }).join('')}</g><line x1="4" y1="-316" x2="96" y2="330" stroke="#dfe8f4" stroke-width="6"/>` : '';
  const body = uniform
    ? `<path d="M-156,760 C-154,240 -140,190 -62,154 L-26,136 L26,136 L62,154 C140,190 154,240 156,760Z" fill="#f5f7fb"/><path d="M-62,154 L-26,134 L0,214 L-50,206 L-92,176Z M62,154 L26,134 L0,214 L50,206 L92,176Z" fill="#2c4a86"/><path d="M-66,160 L-24,142 M66,160 L24,142" stroke="#fff" stroke-width="3"/><path d="M0,206 L-30,250 L-6,238 L0,300 L6,238 L30,250Z" fill="#c8404f"/>`
    : `<path d="M-172,760 C-168,250 -156,196 -66,156 L-26,138 L26,138 L66,156 C156,196 168,250 172,760Z" fill="url(#${cg})"/><path d="M-31,112 C-12,126 12,126 31,112 L42,160 C14,182 -14,182 -42,160Z" fill="#f6efe4"/><path d="M-31,128 C-12,142 12,142 31,128 M-36,144 C-12,160 12,160 36,144" stroke="#cfc0ad" stroke-width="2.4" fill="none"/><path d="M-66,156 L-38,142 L0,262 L-54,232 L-66,206 L-98,190Z" fill="${coat}" stroke="#94795a" stroke-width="2.4"/><path d="M66,156 L38,142 L0,262 L54,232 L66,206 L98,190Z" fill="${coat}" stroke="#94795a" stroke-width="2.4"/><path d="M0,262 L0,760" stroke="#94795a" stroke-width="2.4"/><circle cx="16" cy="312" r="6" fill="#7b6248"/><circle cx="16" cy="372" r="6" fill="#7b6248"/>`;
  return `<defs>${lin(hg, [[0, hair[1]], [0.5, hair[0]], [1, '#12131f']])}${lin(ir, [[0, '#3b2027'], [0.55, '#86513a'], [1, '#dba066']])}${lin(cg, [[0, coat], [1, '#8f7757']])}<clipPath id="${c}"><path d="${face}"/></clipPath></defs>${umb}<g transform="rotate(${tilt})">
<path d="M0,-162 C-74,-164 -114,-110 -114,-38 C-114,44 -130,130 -122,244 C-92,258 -66,250 -50,246 L50,246 C66,250 92,258 122,244 C130,130 114,44 114,-38 C114,-110 74,-164 0,-162Z" fill="url(#${hg})"/></g>${body}<g transform="rotate(${tilt})">
<path d="M-24,76 L-25,126 C-20,146 20,146 25,126 L24,76Z" fill="${L.skin}"/><path d="M-24,88 C-10,114 10,114 24,88 L25,112 C10,132 -10,132 -25,112Z" fill="${L.shade}" opacity=".55"/>
<path d="${face}" fill="${L.skin}"/><g clip-path="url(#${c})"><path d="M-80,-60 L80,-60 L80,4 C56,-4 40,16 24,10 C6,0 -10,18 -26,8 C-44,2 -60,18 -80,8Z" fill="${L.shade}" opacity=".36"/><path d="M36,-60 C62,0 56,60 6,106 L90,106 L90,-60Z" fill="${L.shade}" opacity=".3"/><ellipse cx="-48" cy="52" rx="17" ry="8" fill="#f08a80" opacity=".34" filter="url(#b4)"/><ellipse cx="48" cy="52" rx="17" ry="8" fill="#f08a80" opacity=".34" filter="url(#b4)"/></g>
${eye(1)}${eye(-1)}${brow(1)}${brow(-1)}<path d="M1,50 l4,6 l-6,2" fill="none" stroke="${L.shade}" stroke-width="2.4" stroke-linecap="round"/>${mth}
<path d="M-86,34 C-100,-30 -94,-116 -30,-142 C0,-154 42,-152 68,-130 C104,-98 98,-28 88,34 C84,12 80,-6 72,-22 C70,-10 67,0 60,10 C57,-14 51,-34 41,-54 C41,-30 37,-12 28,6 C22,-16 14,-38 3,-60 C0,-34 -8,-14 -21,6 C-22,-14 -24,-30 -26,-46 C-36,-24 -47,-6 -61,10 C-60,-4 -62,-14 -64,-22 C-73,-6 -81,12 -86,34Z" fill="url(#${hg})"/>
<path d="M-84,-14 C-100,30 -104,100 -92,168 C-88,178 -80,176 -79,166 C-85,108 -83,54 -70,12Z M84,-14 C100,30 104,100 92,168 C88,178 80,176 79,166 C85,108 83,54 70,12Z" fill="url(#${hg})"/>
<path d="M-82,-68 C-52,-100 52,-100 82,-68 L77,-54 C64,-70 54,-62 45,-74 C35,-60 26,-74 16,-79 C8,-64 -4,-78 -12,-80 C-22,-64 -34,-76 -45,-74 C-54,-60 -65,-70 -77,-54Z" fill="#8f9bd8" opacity=".2"/>
<path d="M-114,-38 C-114,-110 -74,-164 0,-162 C-66,-156 -106,-106 -107,-36 C-107,42 -121,126 -116,240 L-122,244 C-130,130 -114,44 -114,-38Z" fill="${L.rim}" opacity="${light === 'studio' ? 0 : 0.62}"/>${pin ? flower(66, -56, 1.35) : ''}</g>
<path d="M-172,760 C-168,250 -156,196 -66,156 L-62,161 C-148,202 -160,254 -164,760Z" fill="${L.rim}" opacity="${light === 'studio' || uniform ? 0 : 0.55}"/>`;
}

/** 陆沉：深色短发，右眉浅疤，深灰风衣。 */
export function lu({ light = 'night', eyes = 'open', coat = ['#4a566e', '#232b3d'], mouth = 'flat', wet = true, tilt = 0, scar = true, look = 0 } = {}) {
  const L = LIGHT[light], c = uid('y'), hg = uid('q'), ir = uid('j'), cg = uid('x'), dk = '#1b1a28', H0 = '#23242f', H1 = '#4a4d63';
  const face = 'M-74,-20 C-76,30 -70,58 -54,80 C-38,99 -16,114 0,114 C16,114 38,99 54,80 C70,58 76,30 74,-20 C74,-90 40,-122 0,-122 C-40,-122 -74,-90 -74,-20Z';
  const eye = (m) => { if (eyes === 'smile') return `<path transform="scale(${m},1)" d="M-57,20 C-47,7 -27,7 -15,20" fill="none" stroke="${dk}" stroke-width="5" stroke-linecap="round"/>`; const e = uid('e'); return `<g transform="translate(${look * 3},0) scale(${m},1)"><clipPath id="${e}"><path d="M-57,11 C-47,-1 -25,-1 -13,13 C-18,25 -28,30 -38,29 C-48,28 -55,21 -57,11Z"/></clipPath><g clip-path="url(#${e})"><rect x="-62" y="-6" width="52" height="40" fill="#fbf8f6"/><rect x="-62" y="-6" width="52" height="13" fill="${L.shade}" opacity=".45"/><ellipse cx="-35" cy="14" rx="11.5" ry="14" fill="url(#${ir})"/><circle cx="-35" cy="13" r="5.6" fill="#10131c"/><circle cx="-39" cy="8" r="3.6" fill="#fff"/></g><path d="M-62,12 C-50,-6 -26,-7 -9,13 C-26,3 -48,4 -56,14Z" fill="${dk}"/><path d="M-48,29 C-42,32 -34,32 -27,29" fill="none" stroke="${dk}" stroke-width="1.5" opacity=".5"/></g>`; };
  const brow = (m) => `<path transform="scale(${m},1)" d="M-63,-9 C-48,-23 -28,-21 -11,-9 L-14,-3 C-28,-12 -46,-13 -61,-3Z" fill="${H0}"/>`;
  const mth = { flat: `<path d="M-14,80 C-4,82 6,82 15,79" stroke="#7d4048" stroke-width="3" fill="none" stroke-linecap="round"/>`, open: `<path d="M-12,77 C-4,76 6,76 13,77 C9,84 -7,84 -12,77Z" fill="#5d3138"/><path d="M-15,77 C-4,75 6,75 16,77" stroke="#6b3a42" stroke-width="2.4" fill="none" stroke-linecap="round"/>`, smile: `<path d="M-19,76 C-8,88 9,88 20,75" stroke="#7d4048" stroke-width="3.2" fill="none" stroke-linecap="round"/>` }[mouth];
  return `<defs>${lin(hg, [[0, H1], [0.55, H0], [1, '#15161e']])}${lin(ir, [[0, '#1f2a3a'], [1, '#6f8fae']])}${lin(cg, [[0, coat[0]], [1, coat[1]]])}<clipPath id="${c}"><path d="${face}"/></clipPath></defs>
<path d="M-90,-20 C-97,36 -86,66 -68,82 L68,82 C86,66 97,36 90,-20Z" fill="${H0}" transform="rotate(${tilt})"/>
<path d="M-212,780 C-206,268 -190,208 -78,164 L-30,144 L30,144 L78,164 C190,208 206,268 212,780Z" fill="url(#${cg})"/>
<path d="M-30,84 L-32,140 C-20,160 20,160 32,140 L30,84Z" fill="${L.skin}"/><path d="M-30,96 C-12,126 12,126 30,96 L32,122 C12,144 -12,144 -32,122Z" fill="${L.shade}" opacity=".55"/>
<path d="M-38,126 C-14,146 14,146 38,126 L54,190 C16,214 -16,214 -54,190Z" fill="#20242f"/><path d="M-41,142 C-14,164 14,164 41,142" stroke="#3b4153" stroke-width="3" fill="none"/>
<path d="M-44,108 L-92,146 L-112,214 L-64,226 L0,318 L-30,204Z" fill="${coat[0]}" stroke="#141a28" stroke-width="2.6"/><path d="M44,108 L92,146 L112,214 L64,226 L0,318 L30,204Z" fill="${coat[0]}" stroke="#141a28" stroke-width="2.6"/><path d="M0,318 L0,780" stroke="#141a28" stroke-width="3"/><circle cx="-26" cy="352" r="7" fill="#171c28"/><circle cx="26" cy="352" r="7" fill="#171c28"/>
<g transform="rotate(${tilt})"><path d="${face}" fill="${L.skin}"/><g clip-path="url(#${c})"><path d="M-80,-60 L80,-60 L80,-2 C50,8 30,-4 10,6 C-14,16 -44,-2 -80,6Z" fill="${L.shade}" opacity=".4"/><path d="M34,-60 C60,0 56,70 8,116 L90,116 L90,-60Z" fill="${L.shade}" opacity=".34"/></g>
${eye(1)}${eye(-1)}${brow(1)}${brow(-1)}${scar ? `<path d="M41,-24 L49,-1" stroke="#f3cdb8" stroke-width="4"/><path d="M50,3 L53,9" stroke="#c98d80" stroke-width="2.4"/>` : ''}<path d="M0,30 L8,56 L-3,60" fill="none" stroke="${L.shade}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>${mth}
<path d="M-88,30 C-106,-54 -90,-134 -22,-156 C42,-172 104,-124 96,-36 C96,-14 94,8 88,28 C86,8 82,-10 76,-26 C70,-12 64,-4 54,0 C58,-18 56,-36 48,-54 C40,-30 24,-12 2,-2 C10,-20 12,-38 8,-58 C-6,-32 -28,-12 -54,-4 C-46,-18 -44,-32 -46,-46 C-62,-26 -80,0 -88,30Z" fill="url(#${hg})"/>
<path d="M-72,-84 C-44,-118 30,-124 66,-90 L58,-78 C44,-92 34,-84 24,-94 C10,-80 0,-92 -12,-94 C-24,-80 -36,-88 -46,-84 C-54,-74 -62,-78 -72,-84Z" fill="#9aa6cf" opacity=".18"/>
<path d="M-88,30 C-106,-54 -90,-134 -22,-156 C-76,-132 -96,-62 -83,10Z" fill="${L.rim}" opacity="${light === 'studio' ? 0 : 0.6}"/>${wet ? `<path d="M-30,10 l-2,14 M22,-6 l2,12 M-66,44 l-2,12 M60,60 l0,12" stroke="#e8f3ff" stroke-width="3" stroke-linecap="round" opacity=".75"/>` : ''}</g>
<path d="M-212,780 C-206,268 -190,208 -78,164 L-73,170 C-182,213 -197,270 -203,780Z" fill="${L.rim}" opacity="${light === 'studio' ? 0 : 0.5}"/>`;
}

/** 远景里的小人。k 为身高，front/back。 */
export function figure(who, { x, y, k = 200, umbrella = false, back = false, flip = false, light = 'night', sit = false } = {}) {
  const s = k / 400, L = LIGHT[light], z = who === 'zhi', hair = z ? '#1c1f33' : '#262733', coat = z ? '#cdb592' : '#46526a', cd = z ? '#9a8260' : '#2a3346', rim = L.rim;
  const legs = sit ? '' : z ? `<path d="M-17,-120 L-20,-10 L-6,-10 L-3,-120Z M17,-120 L20,-10 L6,-10 L3,-120Z" fill="#2b2f45"/><path d="M-24,-10 L-4,-10 L-4,0 L-27,0Z M24,-10 L4,-10 L4,0 L27,0Z" fill="#171923"/>` : `<path d="M-24,-140 L-26,-8 L-6,-8 L-2,-140Z M24,-140 L26,-8 L6,-8 L2,-140Z" fill="#1d2331"/><path d="M-31,-8 L-5,-8 L-5,0 L-34,0Z M31,-8 L5,-8 L5,0 L34,0Z" fill="#10131b"/>`;
  const body = z ? `<path d="M-30,-312 C-52,-304 -56,-280 -60,-210 L-58,-96 L58,-96 L60,-210 C56,-280 52,-304 30,-312Z" fill="${coat}"/><path d="M0,-300 L0,-96" stroke="${cd}" stroke-width="3"/><path d="M12,-312 C56,-304 58,-280 60,-210 L58,-96 L30,-96Z" fill="${cd}" opacity=".6"/>` : `<path d="M-38,-322 C-66,-312 -70,-284 -72,-206 L-64,-86 L64,-86 L72,-206 C70,-284 66,-312 38,-322Z" fill="${coat}"/><path d="M0,-306 L0,-86" stroke="${cd}" stroke-width="3"/><path d="M14,-322 C66,-312 70,-284 72,-206 L64,-86 L34,-86Z" fill="${cd}" opacity=".7"/>`;
  const head = z ? `<path d="M0,-398 C-34,-398 -44,-370 -44,-344 C-44,-310 -48,-268 -44,-236 L44,-236 C48,-268 44,-310 44,-344 C44,-370 34,-398 0,-398Z" fill="${hair}"/>${back ? '' : `<path d="M-26,-352 C-26,-328 -10,-314 0,-314 C10,-314 26,-328 26,-352 C26,-372 -26,-372 -26,-352Z" fill="${L.skin}"/><path d="M-30,-344 C-30,-378 30,-378 30,-344 C20,-362 8,-356 0,-364 C-8,-356 -20,-362 -30,-344Z" fill="${hair}"/><path d="M-15,-344 l8,0 M7,-344 l8,0" stroke="#2a1f33" stroke-width="4" stroke-linecap="round"/>`}${back ? '' : flower(26, -366, 0.62)}` : `<path d="M0,-404 C-34,-404 -40,-376 -38,-346 L-30,-326 L30,-326 L38,-346 C40,-376 34,-404 0,-404Z" fill="${hair}"/>${back ? '' : `<path d="M-26,-358 C-26,-332 -12,-318 0,-318 C12,-318 26,-332 26,-358 C26,-376 -26,-376 -26,-358Z" fill="${L.skin}"/><path d="M-32,-350 C-34,-390 34,-390 32,-350 C22,-368 10,-362 2,-370 C-8,-360 -20,-364 -32,-350Z" fill="${hair}"/><path d="M-16,-350 l9,0 M7,-350 l9,0" stroke="#1b1a28" stroke-width="4" stroke-linecap="round"/>`}`;
  const ax = z ? 0 : 10;
  const arms = [1, -1].map((m) => `<g transform="scale(${m},1)"><path d="M${-34 - ax},-300 C${-58 - ax},-280 ${-64 - ax},-220 ${-60 - ax},-158 L${-45 - ax},-158 C${-46 - ax},-210 ${-42 - ax},-250 ${-32 - ax},-282Z" fill="${m > 0 ? coat : cd}" stroke="${cd}" stroke-width="2"/><ellipse cx="${-52 - ax}" cy="-151" rx="7" ry="9" fill="${L.skin}"/></g>`).join('');
  const umb = umbrella ? `<path d="M-130,-372 C-122,-470 -46,-506 0,-506 C46,-506 122,-470 130,-372 C112,-386 98,-386 86,-372 C66,-388 46,-388 30,-373 C14,-388 -14,-388 -30,-373 C-46,-388 -66,-388 -86,-372 C-98,-386 -112,-386 -130,-372Z" fill="#dcebff" opacity=".34"/><path d="M-130,-372 C-122,-470 -46,-506 0,-506 C46,-506 122,-470 130,-372 M0,-506 C-60,-480 -84,-430 -86,-372 M0,-506 C-20,-480 -30,-430 -30,-373 M0,-506 C20,-480 30,-430 30,-373 M0,-506 C60,-480 84,-430 86,-372" fill="none" stroke="#f2f8ff" stroke-width="3" opacity=".8"/><line x1="0" y1="-506" x2="34" y2="-226" stroke="#e8eff8" stroke-width="4"/>` : '';
  return `<g transform="translate(${x},${y}) scale(${flip ? -s : s},${s})"><ellipse cx="0" cy="2" rx="74" ry="11" fill="#050914" opacity=".5"/>${sit ? '' : `<g transform="scale(1,-0.5)" opacity=".22" filter="url(#b4)">${body}</g>`}${legs}${body}${arms}${head}<path d="${z ? 'M-30,-312 C-52,-304 -56,-280 -60,-210 L-58,-96 L-50,-96 L-51,-210 C-48,-276 -44,-298 -26,-306Z' : 'M-38,-322 C-66,-312 -70,-284 -72,-206 L-64,-86 L-54,-86 L-62,-206 C-60,-280 -56,-304 -34,-314Z'}" fill="${rim}" opacity="${light === 'studio' ? 0 : 0.75}"/><path d="M-43,-344 C-43,-372 -30,-396 0,-398 C-24,-388 -35,-368 -35,-344Z" fill="${rim}" opacity="${light === 'studio' ? 0 : 0.6}"/>${umb}</g>`;
}

/** 定稿用的侧面全身。 */
export function side(who, { x, y, k = 200 } = {}) {
  const s = k / 400, z = who === 'zhi', hair = z ? '#1c1f33' : '#262733', h2 = z ? '#31375a' : '#43465a', coat = z ? '#cdb592' : '#46526a', cd = z ? '#9a8260' : '#2a3346', skin = LIGHT.studio.skin, sh = LIGHT.studio.shade;
  const legs = z ? `<path d="M-14,-110 L-16,-10 L-2,-10 L2,-110Z" fill="#232739"/><path d="M-4,-110 L-4,-10 L12,-10 L14,-110Z" fill="#2f3450"/><path d="M-16,-10 L0,-10 L8,0 L-18,0Z M-5,-10 L12,-10 L24,0 L-7,0Z" fill="#171923"/>` : `<path d="M-20,-120 L-20,-8 L0,-8 L4,-120Z" fill="#171c28"/><path d="M-6,-120 L-6,-8 L14,-8 L18,-120Z" fill="#212838"/><path d="M-21,-8 L0,-8 L10,0 L-23,0Z M-7,-8 L14,-8 L29,0 L-9,0Z" fill="#10131b"/>`;
  const w = z ? 0 : 7;
  const body = `<path d="M${-20 - w},-314 C${-38 - w},-298 ${-38 - w},-262 ${-41 - w},-210 L${-45 - w},${z ? -94 : -84} L${34 + w},${z ? -94 : -84} L${32 + w},-210 C${31 + w},-266 ${27 + w},-300 ${14 + w},-314Z" fill="${coat}"/><path d="M${14 + w},-314 C${27 + w},-300 ${31 + w},-266 ${32 + w},-210 L${34 + w},${z ? -94 : -84} L${20 + w},${z ? -94 : -84} L${20 + w},-210 C${20 + w},-262 ${16 + w},-296 ${6 + w},-314Z" fill="${cd}" opacity=".65"/><path d="M-14,-296 C-24,-262 -24,-204 -17,-152 L${3 + w},-152 C${7 + w},-206 ${9 + w},-262 ${7 + w},-292Z" fill="${coat}" stroke="${cd}" stroke-width="2.2"/><ellipse cx="${-6 + w / 2}" cy="-145" rx="8" ry="9" fill="${skin}"/><path d="M-10,-322 L16,-322 L18,-306 L-14,-306Z" fill="${z ? '#f6efe4' : '#20242f'}"/>`;
  const face = `<path d="M-8,-376 C12,-382 27,-370 28,-353 L35,-341 L29,-338 L30,-333 L27,-330 C26,-319 14,-314 4,-317 L-10,-328Z" fill="${skin}"/><path d="M4,-317 C-2,-322 -8,-330 -10,-338 L0,-338 C2,-328 6,-321 14,-316Z" fill="${sh}" opacity=".45"/><path d="M17,-351 C20,-354 25,-353 26,-350 L25,-341 C21,-340 18,-344 17,-351Z" fill="${z ? '#86513a' : '#3c5570'}"/><path d="M15,-351 C19,-356 25,-355 28,-351" stroke="#2a1f33" stroke-width="2.6" fill="none"/>`;
  const hd = z ? `<path d="M-2,-400 C-38,-400 -48,-372 -46,-342 C-45,-300 -52,-262 -46,-232 L-6,-232 C-10,-276 -6,-306 0,-330 C4,-350 10,-360 28,-354 C32,-382 22,-400 -2,-400Z" fill="${hair}"/><path d="M28,-354 C30,-382 14,-392 0,-388 C6,-376 14,-362 28,-354Z" fill="${h2}"/><path d="M-3,-352 C-8,-320 -8,-290 -5,-262 L4,-264 C1,-292 4,-320 8,-344Z" fill="${h2}"/>${flower(4, -370, 0.66)}` : `<path d="M0,-406 C-36,-406 -44,-378 -40,-346 L-32,-322 L-8,-324 C-6,-338 -2,-346 6,-350 C8,-360 16,-362 28,-356 C34,-386 26,-406 0,-406Z" fill="${hair}"/><path d="M29,-355 C32,-386 14,-396 0,-392 C4,-378 14,-364 29,-355Z" fill="${h2}"/><path d="M-6,-346 q8,-5 9,4 q-1,9 -8,8Z" fill="${skin}"/>`;
  return `<g transform="translate(${x},${y}) scale(${s})"><ellipse cx="0" cy="2" rx="60" ry="10" fill="#050914" opacity=".4"/>${legs}${body}${face}${hd}</g>`;
}

const at = (x, y, s, body, flip = false) => `<g transform="translate(${x},${y}) scale(${flip ? -s : s},${s})">${body}</g>`;
const tint = (w, h, c, a, m = 'multiply') => `<rect width="${w}" height="${h}" fill="${c}" opacity="${a}" style="mix-blend-mode:${m}"/>`;

/* ---------- 14 个镜头 ---------- */
export const SHOTS = {
  1: (w, h, o = {}) => doc(w, h, stationBG(w, h, { seed: 1 + (o.v || 0) }) + figure('zhi', { x: w * (w > h ? 0.44 : 0.42), y: h * (w > h ? 0.93 : 0.84), k: h * (w > h ? 0.5 : 0.27), umbrella: true }) + rain(w, h, 2 + (o.v || 0), 210)),
  2: (w, h, o = {}) => { const v = o.v || 0, s = (Math.min(w, h) / 540) * [1.28, 1.42, 1.2][v % 3]; return doc(w, h, stationBG(w, h, { seed: 1, soft: 8, lampX: 0.18 }) + bokeh(w * 0.4, h * 0.25, w * 0.6, h * 0.35, 7 + v, 16) + at(w * [0.5, 0.46, 0.55][v % 3], h * (w > h ? 0.52 : [0.45, 0.46, 0.43][v % 3]), s, zhi({ umbrella: true, tilt: [-3, 2, -5][v % 3], pin: o.pin ?? true, coat: o.coat, mouth: ['flat', 'open', 'flat'][v % 3], look: [0, 1, -1][v % 3] })) + rain(w, h, 5 + v, 120, 0.13, 0.5), { grade: tint(w, h, '#7f93c9', 0.38) }); },
  3: (w, h, o = {}) => { const v = o.v || 0, s = (Math.min(w, h) / 540) * [1.02, 1.16][v % 2]; return doc(w, h, stationBG(w, h, { seed: 1, soft: 4, lampX: 0.2 }) + at(w * [0.52, 0.47][v % 2], h * (w > h ? 0.44 : 0.42), s, lu({ tilt: [2, -2][v % 2], mouth: ['open', 'flat'][v % 2] })) + `<g transform="translate(${w * 0.66},${h * (w > h ? 0.86 : 0.76)}) rotate(-14) scale(${s * 0.95})"><rect x="-58" y="-32" width="116" height="64" rx="5" fill="#f0c98f"/><rect x="-58" y="-32" width="116" height="16" rx="5" fill="#cf7a4e"/><path d="M-44,2 h48 M-44,14 h70" stroke="#8a5a3a" stroke-width="4"/></g>` + rain(w, h, 9 + v, 170, 0.13, 0.5), { grade: tint(w, h, '#7f93c9', 0.42) }); },
  4: (w, h, o = {}) => { const v = o.v || 0, s = (Math.min(w, h) / 540) * [1.9, 2.1][v % 2]; return doc(w, h, stationBG(w, h, { seed: 1, soft: 14, lampX: 0.16 }) + at(w * 0.5, h * (w > h ? 0.5 : 0.47), s, zhi({ eyes: 'closed', tilt: 7, mouth: 'sad' })) + `<path d="M${w * 0.36},${h * 0.545} q-4,16 0,22 q5,-6 0,-22" fill="#eaf5ff" opacity=".9"/>` + rain(w, h, 13 + v, 60, 0.13, 0.55), { grade: tint(w, h, '#6f86c4', 0.42) }); },
  5: (w, h, o = {}) => doc(w, h, stationBG(w, h, { seed: 1, train: 1, lampX: 0.2 }) + figure('zhi', { x: w * 0.3, y: h * (w > h ? 0.96 : 0.86), k: h * (w > h ? 0.5 : 0.25), umbrella: true, back: true }) + figure('lu', { x: w * (w > h ? 0.45 : 0.52), y: h * (w > h ? 0.94 : 0.845), k: h * (w > h ? 0.53 : 0.265), back: true }) + rain(w, h, 17, 230, 0.13, 0.5), { grade: tint(w, h, '#bcd4ff', 0.12, 'screen') }),
  6: (w, h) => doc(w, h, carriageBG(w, h) + at(w * 0.24, h * 0.64, (Math.min(w, h) / 540) * 0.66, zhi({ light: 'cabin', look: 1 })) + at(w * 0.77, h * 0.6, (Math.min(w, h) / 540) * 0.66, lu({ light: 'cabin', wet: false, look: -1 })) + `<rect y="${h * 0.88}" width="${w}" height="${h * 0.14}" fill="#46a08a"/>`),
  7: (w, h) => doc(w, h, windowBG(w, h) + at(w * 0.46, h * (w > h ? 0.44 : 0.44), (Math.min(w, h) / 540) * 1.2, lu({ light: 'cabin', wet: false, mouth: 'open', look: 1 })), { grade: tint(w, h, '#a8c2d8', 0.25) }),
  8: (w, h) => { const s = Math.min(w, h) / 540; return doc(w, h, windowBG(w, h, { soft: 8 }) + `<g transform="translate(${w * 0.5},${h * 0.56}) rotate(-9) scale(${s * 1.25})"><rect x="-176" y="-98" width="352" height="204" rx="12" fill="#04101f" opacity=".5" filter="url(#b8)"/><rect x="-180" y="-108" width="360" height="206" rx="12" fill="#f5d9ab"/><rect x="-180" y="-108" width="360" height="42" rx="12" fill="#d57f52"/><rect x="-180" y="-82" width="360" height="16" fill="#d57f52"/><g font-family="Noto Sans SC Variable,sans-serif" fill="#4d3222"><text x="-160" y="-79" font-size="19" fill="#fff" font-weight="700">硬座客票</text><text x="-158" y="-20" font-size="36" font-weight="800">栀子站</text><text x="34" y="-20" font-size="36" font-weight="800">海城</text><path d="M-32,-32 h50 l-9,-8 m9,8 l-9,8" stroke="#a5542e" stroke-width="4" fill="none"/><text x="-158" y="22" font-size="20" font-weight="600">2019 年 12 月 28 日  23:47 开</text><text x="-158" y="56" font-size="17">06 车 12A 号 · 限乘当日当次车</text></g><path d="M96,48 h66 M96,58 h66 M96,68 h50" stroke="#4d3222" stroke-width="5"/><path d="M-180,-20 L-60,98" stroke="#d8b37c" stroke-width="3" opacity=".8"/></g>` + bokeh(0, h * 0.75, w, h * 0.2, 4, 9), { grade: tint(w, h, '#d8c3a0', 0.18) }); },
  9: (w, h) => { const s = (Math.min(w, h) / 540) * 1.3; return doc(w, h, windowBG(w, h) + `<g opacity=".3" filter="url(#b2)">${at(w * 0.76, h * 0.36, s * 0.86, zhi({ light: 'night' }), true)}</g>` + at(w * 0.36, h * 0.47, s, zhi({ light: 'cabin', look: 1.6, tilt: 3 })), { grade: tint(w, h, '#a8c2d8', 0.25) }); },
  10: (w, h) => { const s = Math.min(w, h) / 540; return doc(w, h, `<rect width="${w}" height="${h}" fill="#21584c"/><g filter="url(#b8)"><rect y="0" width="${w}" height="${h * 0.3}" fill="#13332d"/>${bokeh(0, 0, w, h * 0.3, 3, 14)}</g><g transform="translate(${w * 0.5},${h * 0.52}) rotate(11) scale(${s * 1.3})"><rect x="-126" y="-250" width="252" height="516" rx="38" fill="#000" opacity=".5" filter="url(#b14)"/><ellipse cx="0" cy="0" rx="290" ry="380" fill="#8fd0ff" opacity=".2" filter="url(#b26)" style="mix-blend-mode:screen"/><rect x="-126" y="-262" width="252" height="516" rx="38" fill="#0b0f18" stroke="#8fa3bd" stroke-width="4"/><rect x="-112" y="-248" width="224" height="488" rx="27" fill="#16335c"/><rect x="-112" y="-248" width="224" height="488" rx="27" fill="#6fb0e8" opacity=".25"/><circle cx="0" cy="-120" r="44" fill="#eef6ff"/><path d="M-9,-146 h18 v17 h17 v18 h-17 v17 h-18 v-17 h-17 v-18 h17Z" fill="#e2574c"/><g font-family="Noto Sans SC Variable,sans-serif" text-anchor="middle" fill="#fff"><text y="-34" font-size="31" font-weight="700">海城医院</text><text y="0" font-size="17" opacity=".75">来电…</text></g><circle cx="-54" cy="170" r="31" fill="#e8504b"/><circle cx="54" cy="170" r="31" fill="#3fc77a"/><path d="M-70,175 q16,-16 32,0 M44,162 q3,18 20,17" stroke="#fff" stroke-width="7" fill="none" stroke-linecap="round"/></g>`); },
  11: (w, h) => doc(w, h, roofBG(w, h) + figure('zhi', { x: w * 0.5, y: h * (w > h ? 0.9 : 0.8), k: h * (w > h ? 0.42 : 0.2), light: 'dawn', back: true }), { vignette: 0.25 }),
  12: (w, h) => doc(w, h, roofBG(w, h, { soft: 4 }) + at(w * 0.29, h * 0.52, (Math.min(w, h) / 540) * 0.84, zhi({ light: 'dawn', mouth: 'smile', look: 1 })) + at(w * 0.75, h * 0.47, (Math.min(w, h) / 540) * 0.84, lu({ light: 'dawn', wet: false, look: -1 })), { vignette: 0.25 }),
  13: (w, h) => doc(w, h, roofBG(w, h, { soft: 8, sheets: false }) + at(w * 0.5, h * 0.44, (Math.min(w, h) / 540) * 1.3, lu({ light: 'dawn', wet: false, eyes: 'smile', mouth: 'smile', tilt: -4 })), { vignette: 0.25 }),
  14: (w, h) => doc(w, h, roofBG(w, h, { sheets: false }) + figure('zhi', { x: w * 0.41, y: h * (w > h ? 0.95 : 0.84), k: h * (w > h ? 0.52 : 0.27), light: 'dawn', back: true }) + figure('lu', { x: w * (w > h ? 0.53 : 0.6), y: h * (w > h ? 0.95 : 0.84), k: h * (w > h ? 0.56 : 0.29), light: 'dawn', back: true }), { vignette: 0.3 }),
};

/* ---------- 定稿图 ---------- */
const studio = (w, h, a = '#eceff4', b = '#c9d0dc') => { const g = uid('st'); return `<defs>${lin(g, [[0, a], [1, b]])}</defs><rect width="${w}" height="${h}" fill="url(#${g})"/>`; };
export const SHEETS = {
  'zhi-face': (w, h) => doc(w, h, studio(w, h) + at(w / 2, h * 0.47, w / 330, zhi({ light: 'studio' })), { vignette: 0.08, grain: 0.05 }),
  'zhi-front': (w, h) => doc(w, h, studio(w, h) + figure('zhi', { x: w / 2, y: h * 0.94, k: h * 0.84, light: 'studio' }), { vignette: 0.08, grain: 0.05 }),
  'zhi-back': (w, h) => doc(w, h, studio(w, h) + figure('zhi', { x: w / 2, y: h * 0.94, k: h * 0.84, light: 'studio', back: true }), { vignette: 0.08, grain: 0.05 }),
  'zhi-side': (w, h) => doc(w, h, studio(w, h) + side('zhi', { x: w / 2, y: h * 0.94, k: h * 0.84 }), { vignette: 0.08, grain: 0.05 }),
  'lu-side': (w, h) => doc(w, h, studio(w, h, '#e9ecf2', '#bcc6d6') + side('lu', { x: w / 2, y: h * 0.94, k: h * 0.84 }), { vignette: 0.08, grain: 0.05 }),
  'zhi-uniform': (w, h) => doc(w, h, studio(w, h, '#eaf1ee', '#c4d3cd') + at(w / 2, h * 0.47, w / 330, zhi({ light: 'studio', uniform: true, mouth: 'smile', hair: ['#1c1f33', '#3a4066'] })), { vignette: 0.08, grain: 0.05 }),
  'lu-face': (w, h) => doc(w, h, studio(w, h, '#e9ecf2', '#bcc6d6') + at(w / 2, h * 0.46, w / 370, lu({ light: 'studio', wet: false })), { vignette: 0.08, grain: 0.05 }),
  'lu-front': (w, h) => doc(w, h, studio(w, h, '#e9ecf2', '#bcc6d6') + figure('lu', { x: w / 2, y: h * 0.94, k: h * 0.84, light: 'studio' }), { vignette: 0.08, grain: 0.05 }),
  'lu-back': (w, h) => doc(w, h, studio(w, h, '#e9ecf2', '#bcc6d6') + figure('lu', { x: w / 2, y: h * 0.94, k: h * 0.84, light: 'studio', back: true }), { vignette: 0.08, grain: 0.05 }),
  'zhi-pin': (w, h) => { const g = uid('pn'); return doc(w, h, `<defs>${lin(g, [[0, '#3a4170'], [0.6, '#1f2340'], [1, '#141628']])}</defs><rect width="${w}" height="${h}" fill="url(#${g})"/>${[0.1, 0.26, 0.44, 0.63, 0.82].map((x) => `<path d="M${w * x},0 C${w * (x + 0.12)},${h * 0.3} ${w * (x - 0.05)},${h * 0.7} ${w * (x + 0.06)},${h}" stroke="#5a64a0" stroke-width="7" fill="none" opacity=".35"/>`).join('')}<ellipse cx="${w * 0.54}" cy="${h * 0.56}" rx="${w * 0.3}" ry="${w * 0.3}" fill="#080a18" opacity=".5" filter="url(#b14)"/>${flower(w * 0.5, h * 0.5, w / 52)}`, { vignette: 0.3, grain: 0.05 }); },
  'zhi-v1': (w, h) => doc(w, h, studio(w, h, '#f0ebe6', '#d6cabf') + at(w / 2, h * 0.47, w / 330, zhi({ light: 'studio', coat: '#a9b7c9', look: 1 })), { vignette: 0.08, grain: 0.05 }),
  'zhi-v2': (w, h) => doc(w, h, studio(w, h, '#e6eaf2', '#b9c4d8') + at(w / 2, h * 0.47, w / 330, zhi({ light: 'studio', coat: '#d9c3a0', pin: false, tilt: -4 })), { vignette: 0.08, grain: 0.05 }),
  'zhi-v3': (w, h) => doc(w, h, studio(w, h, '#efe9ef', '#cfc0d0') + at(w / 2, h * 0.47, w / 330, zhi({ light: 'studio', coat: '#c98f86', mouth: 'smile', tilt: 3 })), { vignette: 0.08, grain: 0.05 }),
  'zhi-v4': (w, h) => doc(w, h, studio(w, h, '#e8efe9', '#bccdc0') + at(w / 2, h * 0.47, w / 330, zhi({ light: 'studio', coat: '#e4ddd0', hair: ['#2c2030', '#55405c'] })), { vignette: 0.08, grain: 0.05 }),
  'loc-station': (w, h) => doc(w, h, stationBG(w, h, { seed: 1 }) + rain(w, h, 2, 160)),
  'loc-cabin': (w, h) => doc(w, h, carriageBG(w, h)),
  'loc-roof': (w, h) => doc(w, h, roofBG(w, h), { vignette: 0.25 }),
};
