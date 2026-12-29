// 打成一个能单独打开的网页：node bundle.mjs → out/青果Studio-设计稿.html
import { readFileSync, writeFileSync } from 'node:fs';
import { PAGES } from './shoot.mjs';
const here = new URL('.', import.meta.url).pathname, rd = (p) => readFileSync(`${here}${p}`);
const NAMES = { home: '首页', script: '剧本', cast: '设定', canvas: '画布', shots: '分镜', final: '成片', models: '模型' };
const html = {}; for (const k of Object.keys(NAMES)) html[k] = await PAGES[k]();
let all = Object.values(html).join('');
const keys = [...new Set([...all.matchAll(/img\/([\w-]+)\.jpg/g)].map((m) => m[1]))];
const imgs = Object.fromEntries(keys.map((k) => [k, `data:image/jpeg;base64,${rd(`img/${k}.jpg`).toString('base64')}`]));
for (const k in html) html[k] = html[k].replace(/<img src="img\/([\w-]+)\.jpg"/g, '<img data-k="$1"').replace(/background:url\(img\/([\w-]+)\.jpg\)([^"]*)"/g, 'background-repeat:no-repeat" data-bg="$1" data-pos="$2"');
// 只带用到的字
const text = new Set([...all.replace(/<[^>]*>/g, '') + '首页剧本设定画布分镜成片模型深色浅色上一页下一页设计稿不是真的产品可以点键盘左右切换']);
const need = [...text].map((c) => c.codePointAt(0));
const css = (pkg) => { const c = rd(`node_modules/@fontsource-variable/${pkg}/index.css`).toString(); return [...c.matchAll(/@font-face\s*\{[^}]*\}/g)].map((m) => m[0]).filter((b) => { const u = b.match(/unicode-range:\s*([^;}]+)/); if (!u) return true; const rs = u[1].split(',').map((r) => { const [a, z] = r.trim().replace(/U\+/i, '').split('-'); return [parseInt(a, 16), parseInt(z || a, 16)]; }); return need.some((n) => rs.some(([a, z]) => n >= a && n <= z)); }).map((b) => b.replace(/url\((?:\.\/)?([^)]+)\)/g, (_, p) => `url(data:font/woff2;base64,${rd(`node_modules/@fontsource-variable/${pkg}/${p.replace(/['"]/g, '')}`).toString('base64')})`)).join('\n'); };
const fonts = css('inter') + css('noto-sans-sc');
const out = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>青果 Studio 设计稿</title><style>${fonts}${rd('styles.css')}
html,body{margin:0;height:100%;background:#050607;overflow:hidden}#stage{position:absolute;transform-origin:0 0}[data-go]{cursor:pointer}.pg0{display:none}.pg0.on{display:block}
#sw{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);display:flex;gap:2px;padding:5px;border-radius:14px;background:#fff;color:#14181d;box-shadow:0 8px 30px rgba(0,0,0,.55);font:500 13px/1 "Inter Variable","Noto Sans SC Variable",sans-serif;z-index:9;opacity:.35;transition:opacity .15s}#sw:hover{opacity:1}#sw button{all:unset;padding:9px 13px;border-radius:10px;cursor:pointer}#sw button.on{background:#14181d;color:#fff}#sw i{width:1px;background:#d5dade;margin:4px 5px}</style>
<div id="stage">${Object.entries(html).map(([k, h]) => `<div class="pg0" id="p-${k}">${h}</div>`).join('')}</div><div id="sw">${Object.entries(NAMES).map(([k, t]) => `<button data-p="${k}">${t}</button>`).join('')}<i></i><button id="th">浅色</button></div>
<script>const IMG=${JSON.stringify(imgs)};document.querySelectorAll('img[data-k]').forEach(e=>e.src=IMG[e.dataset.k]);document.querySelectorAll('[data-bg]').forEach(e=>{const [p,s]=e.dataset.pos.replace('no-repeat','').split('/');e.style.backgroundImage='url('+IMG[e.dataset.bg]+')';e.style.backgroundPosition=p.trim();e.style.backgroundSize=s.trim()});
const K=${JSON.stringify(Object.keys(NAMES))};let cur='home';const go=k=>{if(!K.includes(k))return;cur=k;document.querySelectorAll('.pg0').forEach(e=>e.classList.toggle('on',e.id==='p-'+k));document.querySelectorAll('#sw [data-p]').forEach(e=>e.classList.toggle('on',e.dataset.p===k));history.replaceState(0,'','#'+k)};
const fit=()=>{const s=Math.min(innerWidth/1680,innerHeight/1050),e=document.getElementById('stage');e.style.transform='scale('+s+')';e.style.left=(innerWidth-1680*s)/2+'px';e.style.top=(innerHeight-1050*s)/2+'px'};addEventListener('resize',fit);fit();
document.addEventListener('click',e=>{const p=e.target.closest('[data-p]'),g=e.target.closest('[data-go]');if(p)go(p.dataset.p);else if(g)go(g.dataset.go)});
document.addEventListener('keydown',e=>{const i=K.indexOf(cur);if(e.key==='ArrowRight')go(K[(i+1)%K.length]);if(e.key==='ArrowLeft')go(K[(i+K.length-1)%K.length])});
document.getElementById('th').onclick=e=>{const l=document.querySelector('.app').classList.contains('light');document.querySelectorAll('.app').forEach(a=>a.classList.toggle('light',!l));e.target.textContent=l?'浅色':'深色'};go(location.hash.slice(1)||'home');</script></html>`;
writeFileSync(`${here}out/青果Studio-设计稿.html`, out); console.log((out.length / 1e6).toFixed(1), 'MB', keys.length, 'images');
