// 剧本：左边原文，中间拆好的场和镜头，右边是要人看一眼的地方。
import { I, SCENES, SHOTS, app, rail, top } from './lib.mjs';

const C = ['#ab9cff', '#b8f04a', '#6cb2ff', '#f58ac0', '#f7b955', '#45d3c2', '#ff9d5c', '#8fd3ff', '#d6a2ff', '#9be08a', '#ffb3a1', '#7fe0d0', '#f2d66b', '#a9b8ff'];
const T = [
  { h: '1-1　旧站台　夜　外' },
  { p: '人物：阿栀、陆沉', dim: 1 },
  { s: 1, x: '雨夜，旧站台只亮着一盏昏黄的站灯。阿栀撑着一把透明伞，独自站在黄线后面。' },
  { u: 1, x: '广播里传来沙沙的电流声，听不清在说什么。' },
  { s: 2, x: '身后传来脚步声，在离她三步远的地方停住。' },
  { s: 2, w: '陆沉', x: '这么晚，还有车吗？' },
  { s: 2, x: '阿栀缓慢抬起伞沿，看着来人。' },
  { s: 2, w: '阿栀', x: '末班车，还有七分钟。' },
  { s: 3, x: '陆沉的风衣湿透了，手里攥着一张旧车票。' },
  { s: 3, w: '陆沉', x: '七年前，你也是这么说的。' },
  { s: 4, x: '<mark>小栀</mark>低下头，雨水顺着伞骨往下滴。' },
  { s: 4, w: '阿栀', o: '心声', x: '原来他都记得。' },
  { s: 5, x: '列车进站，车灯从右边照过来，把两个人照得雪亮。' },
  { h: '1-2　末班车厢　夜　内' },
  { s: 6, x: '车厢空荡荡的，两人隔着过道坐下，谁也没有说话。' },
  { s: 7, x: '陆沉把那张旧车票放在窗台上。' },
  { s: 7, w: '陆沉', x: '票，我一直留着。' },
  { s: 8, x: '车票上的日期，是七年前的今天。' },
  { s: 9, x: '阿栀望着窗外，玻璃上映出她的脸。' },
  { s: 9, w: '阿栀', x: '那天我没有上车，是因为医院打来电话，说我妈妈等不到天亮了。' },
  { s: 10, x: '手机忽然亮起，来电显示：海城医院。' },
  { h: '1-3　医院天台　清晨　外' },
  { s: 11, x: '天刚亮，晾着的白床单被风吹得鼓起来。' },
];

export function scriptPage() {
  const sel = 2;
  const para = (t) => {
    if (t.h) return `<div class="b s13" style="margin:16px 0 8px 46px;padding-left:12px">${t.h}</div>`;
    if (t.p) return `<div class="t3 s12" style="margin:0 0 8px 46px;padding-left:12px">${t.p}</div>`;
    const c = t.u ? 'var(--warn)' : C[t.s - 1], on = t.s === sel;
    const first = !T.slice(0, T.indexOf(t)).some((q) => q.s === t.s) || t.u;
    const x = t.x.replace('<mark>', '<span style="border-bottom:2px solid var(--warn);padding-bottom:1px">').replace('</mark>', '</span>');
    return `<div style="display:flex;align-items:stretch;margin-bottom:3px"><div style="width:46px;flex:none;text-align:right;padding:5px 9px 0 0;font-size:11px;font-weight:600;color:color-mix(in srgb, ${c} 68%, var(--t1))">${first ? (t.u ? I('triangle-alert', 14, '', 2.2).replace('<svg', '<svg style="margin-left:auto"') : t.s) : ''}</div><div style="flex:1;border-left:3px solid ${c};padding:4px 12px;border-radius:0 8px 8px 0;background:${on ? 'color-mix(in srgb,' + c + ' 14%, transparent)' : t.u ? 'var(--warn-d)' : 'transparent'};font-size:13.500px;line-height:1.75">${t.w ? `<span class="b" style="margin-right:4px">${t.w}${t.o ? `<span class="t3 m">（${t.o}）</span>` : ''}：</span>` : ''}<span style="color:${t.w ? 'var(--t1)' : 'var(--t2)'}">${x}</span></div></div>`;
  };
  const left = `<div class="panel" style="left:60px;top:54px;width:486px;bottom:0;border-right-width:1px"><div class="row sb" style="height:52px;padding:0 14px 0 20px;border-bottom:1px solid var(--line)"><div class="row g8"><span class="vio" style="display:flex">${I('file-text', 16)}</span><span class="b s13">第 1 集 重逢.docx</span><span class="t3 s12">512 字</span></div><div class="row g6"><span class="btn sm gho">${I('clipboard-paste', 13)}粘贴</span><span class="btn sm gho">${I('upload', 13)}换文件</span></div></div>
  <div style="padding:2px 20px 0 8px">${T.map(para).join('')}</div>
  <div style="position:absolute;left:0;right:0;bottom:0;height:90px;background:linear-gradient(transparent,var(--bg1) 60%)"></div><div class="row g16 t3 s11" style="position:absolute;left:20px;bottom:16px"><span class="row g6"><i style="width:10px;height:10px;border-radius:3px;background:${C[1]}"></i>颜色对应右边的镜头</span><span class="row g6"><span class="warn" style="display:flex">${I('triangle-alert', 13, '', 2.2)}</span>没有对应镜头的原文</span></div></div>`;

  // 中间：时长条 + 场和镜头
  const tot = 61, bar = `<div style="display:flex;gap:2px;height:26px;border-radius:7px;overflow:hidden">${SHOTS.map((s) => `<div style="flex:${s.sec};background:color-mix(in srgb, ${C[s.n - 1]} ${s.n === sel ? 88 : 34}%, var(--bg2));display:grid;place-items:center;font-size:10.500px;font-weight:600;color:${s.n === sel ? '#131a06' : 'var(--t1)'}">${s.n}</div>`).join('')}</div>`;
  const tiny = (w) => { const c = w === '阿栀' ? '#f58ac0' : '#6cb2ff'; return `<span style="width:18px;height:18px;border-radius:50%;background:color-mix(in srgb, ${c} 26%, var(--bg2));color:${c};font-size:10px;font-weight:700;display:grid;place-items:center;flex:none">${w.slice(-1)}</span>`; };
  const line = (l) => `<span class="row g6" style="height:22px">${tiny(l[0])}<span class="t3 s11">${l[0]}${l[2] ? `·${l[2]}` : ''}</span><span class="s12">“${l[1]}”</span></span>`;
  const rowH = (s) => {
    const on = s.n === sel;
    return `<div style="display:flex;gap:12px;padding:${on ? '12px 14px' : '9px 14px'};border-radius:11px;background:${on ? 'var(--bg3)' : 'var(--bg2)'};border:1px solid ${on ? 'var(--acc-l)' : 'var(--line)'};margin-bottom:6px;position:relative">
    <div style="width:4px;border-radius:3px;background:${C[s.n - 1]};flex:none"></div><div style="width:24px" class="b s14">${s.n}</div>
    <div class="col g4" style="width:92px;flex:none"><span class="row g6"><span class="chip">${s.size}</span><span class="t2 s12">${s.sec} 秒</span></span>${on ? `<span class="t3 s11">${s.cam}</span>` : ''}</div>
    <div class="grow col g4"><div class="s13 ${on ? '' : 'cut'}">${s.act}</div>${s.lines.length ? `<div class="col">${s.lines.map(line).join('')}</div>` : ''}${on ? `<div class="row g6" style="margin-top:6px"><span class="btn sm">${I('split', 13)}在这里拆开</span><span class="btn sm">${I('merge', 13)}和下一个合并</span><span class="btn sm">${I('pencil', 13)}改写</span><span class="btn sm">${I('trash-2', 13)}删除</span></div>` : ''}</div>
    <div class="col g6" style="align-items:flex-end;width:96px;flex:none">${s.n === 9 ? `<span class="chip warn">念不完</span>` : s.n === 8 ? `<span class="chip line">${I('link-2', 11)}和 7 合成一段</span>` : `<span class="t3" style="display:flex">${I('grip-vertical', 15)}</span>`}</div></div>`;
  };
  const scene = (c, list, more) => `<div class="row g10" style="margin:14px 0 8px"><div style="width:58px;height:34px;border-radius:7px;overflow:hidden;background:var(--bg3);display:grid;place-items:center" class="t3">${I('map-pin', 15)}</div><div class="grow"><div class="b s13">第 ${c.n} 场　${c.name} · ${c.time}</div><div class="t3 s11">${SHOTS.filter((s) => s.sc === c.n).length} 个镜头 · ${c.sec} 秒</div></div>${more || `<span class="btn sm none">${I('plus', 13)}加镜头</span>`}</div>${list.map(rowH).join('')}`;
  const mid = `<div style="position:absolute;left:546px;top:54px;right:356px;bottom:76px;overflow:hidden"><div class="row sb" style="height:52px;padding:0 22px;border-bottom:1px solid var(--line)"><div class="row g10"><span class="b s14">拆成 3 场、14 个镜头</span><span class="chip acc">AI 拆的，你可以改</span></div><div class="row g8"><span class="seg"><span class="on">${I('rows-3', 13)}卡片</span><span>${I('table-2', 13)}表格</span></span><span class="btn sm gho" style="height:30px">${I('refresh-cw', 13)}重新拆</span></div></div>
  <div style="padding:14px 22px 0"><div class="row sb s12" style="margin-bottom:7px"><span class="t2">总时长 <b style="color:var(--t1)">61 秒</b>，目标约 60 秒</span><span class="t3 s11">每段最长 15 秒，每个镜头 2–5 秒</span></div>${bar}${scene(SCENES[0], SHOTS.slice(0, 5))}${scene(SCENES[1], SHOTS.slice(5, 10))}</div><div style="position:absolute;left:0;right:0;bottom:0;height:46px;background:linear-gradient(transparent,var(--bg0))"></div></div>`;

  // 右边：要人决定的
  const card = (i, t, d, btns) => `<div style="padding:13px 14px;border-radius:12px;background:var(--bg2);border:1px solid var(--line2)"><div class="row g8" style="margin-bottom:5px;align-items:flex-start"><span class="warn" style="display:flex;margin-top:2px">${I(i, 15, '', 2.1)}</span><span class="b s13">${t}</span></div><div class="t2 s12" style="padding-left:23px;margin-bottom:10px">${d}</div><div class="row g6" style="padding-left:23px">${btns.map((b, k) => `<span class="btn sm ${k ? 'gho' : ''}">${b}</span>`).join('')}</div></div>`;
  const found = (pic, t, d) => `<div class="row g10" style="padding:7px 0">${pic}<div class="grow"><div class="m s13">${t}</div><div class="t3 s11 cut">${d}</div></div><span class="t3" style="display:flex">${I('chevron-right', 14)}</span></div>`;
  const ini = (t, c) => `<span style="width:32px;height:32px;border-radius:9px;background:color-mix(in srgb, ${c} 22%, var(--bg2));color:${c};font-weight:600;display:grid;place-items:center">${t}</span>`;
  const right = `<div class="panel" style="right:0;top:54px;width:356px;bottom:76px;border-left-width:1px"><div class="row sb" style="height:52px;padding:0 18px;border-bottom:1px solid var(--line)"><span class="b s14">要你看一眼 <span class="chip warn" style="margin-left:4px">3</span></span><span class="t3 s11">不处理也能继续</span></div><div class="col g10" style="padding:14px 16px">
  ${card('user-round', '“小栀”是不是阿栀？', '原文第 9 段出现 1 次', ['是，记成别名', '不是，是另一个人'])}
  ${card('align-left', '有一句原文没有镜头', '“广播里传来沙沙的电流声……”', ['加进镜头 1 当音效', '不要这句'])}
  ${card('mic', '镜头 9 的台词念不完', '大约要 5.8 秒，镜头只有 5 秒', ['延长到 7 秒', '拆成两个镜头'])}
  </div><div class="hr"></div><div style="padding:14px 18px"><div class="row sb" style="margin-bottom:6px"><span class="b s13">识别到的</span><span class="t3 s11">下一步逐个定稿</span></div>
  ${found(ini('栀', '#f58ac0'), '阿栀', '9 个镜头 · 3 句台词，1 句心声')}${found(ini('陆', '#6cb2ff'), '陆沉', '8 个镜头 · 3 句台词')}<div class="hr" style="margin:6px 0"></div>${found(ini('站', '#45d3c2'), '旧站台、末班车厢、医院天台', '3 个地点')}${found(ini('物', '#ff9d5c'), '旧车票、透明伞', '2 件反复出现的道具')}</div></div>`;

  const gate = `<div class="panel row" style="left:546px;right:0;bottom:0;height:76px;border-top-width:1px;padding:0 20px 0 22px;gap:22px"><div class="row g12"><span style="width:38px;height:38px;border-radius:11px;background:var(--acc-d);display:grid;place-items:center" class="acc">${I('badge-check', 20)}</span><div><div class="b s14">确认一：剧本和镜头</div><div class="t3 s12">确认后可以再改，改动会标出受影响的镜头</div></div></div><span class="grow"></span><div style="text-align:right"><div class="t3 s11">整集预计</div><div class="b s16">约 ¥145 <span class="t3 m s12">/ 上限 ¥300</span></div></div><span class="btn lg gho">导出分镜表</span><span class="btn lg pri" style="padding:0 20px">确认，去做设定${I('arrow-right', 16, '', 2.2)}</span></div>`;
  return app(rail('works', 0) + top('script', { spent: '0.1', hold: 0, script: 'todo', cast: '', shots: '', final: '', pri: `<div class="btn" style="opacity:.45">${I('download', 15)}导出</div>` }) + left + mid + right + gate);
}
